import { now } from '../db/index.js';
import {
  hashPassword, verifyPassword, burnPasswordCheck, randomToken, sha256, encrypt, decrypt,
  newTotpSecret, verifyTotp, newBackupCodes,
} from '../lib/crypto.js';
import { HttpError } from '../lib/util.js';
import { setAvatarFrame } from '../lib/view.js';

const LOCK_AFTER = 8;              // неудачных попыток подряд
const LOCK_MS = 15 * 60 * 1000;    // на 15 минут
const MFA_LOCK_AFTER = 5;          // неверных кодов 2FA подряд — тоже блокировка на 15 минут
const SESSION_SHORT = 12 * 3600 * 1000;
const SESSION_LONG = 30 * 24 * 3600 * 1000;
const MFA_PENDING_MS = 5 * 60 * 1000;

export const PUBLIC_USER_FIELDS = 'id, username, display_name, role, status, bio, location, website, avatar_hue, avatar_file, banner_file, hide_balance, hide_online, level_override, custom_title, is_official, dev_rank, is_system, reputation, post_count, thread_count, wallet_address, onchain_balance, created_at, last_seen_at';

export function createUsers({ db, config, ledger, settings, audit, mailer, automod }) {
  const pepper = config.secret;

  const byId = (id) => db.get('SELECT * FROM users WHERE id = ?', id);
  const byName = (name) => db.get('SELECT * FROM users WHERE username = ?', name);
  /** Поиск по началу логина или имени (для мессенджера): сначала точные и по логину. */
  const searchByName = (q, limit = 10) => {
    const like = `${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return db.all(`SELECT id, username, display_name, avatar_hue, avatar_file, is_official, dev_rank, is_system, status FROM users
      WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\'
      ORDER BY username = ? COLLATE NOCASE DESC, username LIKE ? ESCAPE '\\' DESC, last_seen_at DESC LIMIT ?`, like, like, q, like, limit);
  };
  const byLogin = (login) => db.get('SELECT * FROM users WHERE username = ? OR email = ?', login, login);

  async function register({ username, email, password }, { ip, role = 'user', verified = false } = {}) {
    if (!settings.get('registration_open') && role === 'user') throw new HttpError(403, 'Регистрация временно закрыта');
    automod.assertClean({ username: ['Логин', username.replace(/[_\-.]+/g, ' ')], username2: ['Логин', username] }, { ip, where: 'register' });
    const exists = db.get('SELECT username = ? COLLATE NOCASE AS byName FROM users WHERE username = ? OR email = ?', username, username, email);
    if (exists) {
      throw new HttpError(409, exists.byName ? 'Этот логин уже занят' : 'Аккаунт с этой почтой уже существует', {
        fields: exists.byName ? { username: 'Этот логин уже занят' } : { email: 'Аккаунт с этой почтой уже существует' },
      });
    }
    const hash = await hashPassword(password, pepper);
    const t = now();
    const id = db.tx(() => {
      const r = db.run(
        `INSERT INTO users(username, email, password_hash, role, email_verified, avatar_hue, password_changed_at, created_at, updated_at, last_login_ip)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        username, email, hash, role, verified ? 1 : 0, Math.floor(Math.random() * 360), t, t, t, ip ?? null,
      );
      const uid = Number(r.lastInsertRowid);
      return uid;
    });
    audit.log('auth.register', { actorId: id, targetType: 'user', targetId: id, ip });
    if (!verified) sendVerification(byId(id));
    return byId(id);
  }

  /**
   * Проверка логина/пароля. Одинаковое сообщение для «нет пользователя» и «неверный пароль»;
   * при отсутствии пользователя всё равно считаем scrypt, чтобы время ответа не выдавало,
   * существует ли аккаунт. После 8 ошибок подряд — блокировка на 15 минут.
   */
  async function authenticate(login, password, { ip } = {}) {
    const generic = new HttpError(401, 'Неверный логин или пароль');
    const u = byLogin(login);
    if (!u) { await burnPasswordCheck(password, pepper); throw generic; }
    if (u.locked_until && u.locked_until > now()) {
      await burnPasswordCheck(password, pepper);
      throw new HttpError(429, 'Слишком много попыток входа. Попробуйте через 15 минут или восстановите пароль.');
    }
    const ok = await verifyPassword(password, u.password_hash, pepper);
    if (!ok) {
      const fails = u.failed_logins + 1;
      const lock = fails >= LOCK_AFTER ? now() + LOCK_MS : null;
      db.run('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', lock ? 0 : fails, lock, u.id);
      audit.log(lock ? 'auth.locked' : 'auth.login_failed', { targetType: 'user', targetId: u.id, ip });
      throw generic;
    }
    if (u.status === 'banned') {
      if (u.banned_until && u.banned_until < now()) {
        db.run("UPDATE users SET status = 'active', ban_reason = NULL, banned_until = NULL WHERE id = ?", u.id);
      }
      // Действующий бан не мешает войти: после входа участник видит только экран блокировки
      // с причиной и сроком (см. banGuard в app.js) и может выйти из аккаунта.
    }
    if (config.requireEmailVerification && !u.email_verified) {
      throw new HttpError(403, 'Подтвердите почту — ссылка в письме после регистрации.');
    }
    db.run('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', u.id);
    return byId(u.id);
  }

  // ---- Сессии: в cookie — случайный токен, в БД — только его SHA-256 ----
  let securityHook = null;
  /** Дополнительный канал для уведомлений безопасности (Telegram-бот). */
  function onSecurityNotice(fn) { securityHook = fn; }

  function createSession(userId, { remember = false, mfaPending = false, ip, ua } = {}) {
    const token = randomToken(32);
    const t = now();
    const ttl = mfaPending ? MFA_PENDING_MS : remember ? SESSION_LONG : SESSION_SHORT;
    db.run(
      'INSERT INTO sessions(id_hash, user_id, mfa_pending, remember, created_at, expires_at, last_seen_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      sha256(token), userId, mfaPending ? 1 : 0, remember && !mfaPending ? 1 : 0, t, t + ttl, t, ip ?? null, String(ua ?? '').slice(0, 300),
    );
    return { token, maxAge: ttl, remember };
  }

  function sessionFromToken(token) {
    if (!token || token.length > 100) return null;
    const s = db.get('SELECT * FROM sessions WHERE id_hash = ?', sha256(token));
    if (!s) return null;
    if (s.expires_at < now()) { db.run('DELETE FROM sessions WHERE id_hash = ?', s.id_hash); return null; }
    return s;
  }

  /**
   * Отметка активности. Сессия скользящая: пока участник заходит, срок продлевается
   * («Запомнить меня» — снова 30 дней с последнего визита, обычная — 12 часов).
   * Возвращает maxAge, если cookie нужно перевыпустить с новым сроком.
   */
  function touchSession(s, ip) {
    const t = now();
    let renewed = null;
    const ttl = s.remember ? SESSION_LONG : SESSION_SHORT;
    // Продлеваем не чаще раза в час (обычная) / раза в сутки (долгая), чтобы не писать в БД на каждый запрос.
    const step = s.remember ? 24 * 3600 * 1000 : 3600 * 1000;
    if (t + ttl - s.expires_at > step) {
      db.run('UPDATE sessions SET expires_at = ? WHERE id_hash = ?', t + ttl, s.id_hash);
      if (s.remember) renewed = ttl;
    }
    if (t - s.last_seen_at > 60_000) {
      db.run('UPDATE sessions SET last_seen_at = ?, ip = ? WHERE id_hash = ?', t, ip ?? s.ip, s.id_hash);
      db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', t, s.user_id);
    }
    return renewed;
  }

  const liftExpiredBan = (userId) => db.run("UPDATE users SET status = 'active', ban_reason = NULL, banned_until = NULL WHERE id = ? AND status = 'banned' AND banned_until IS NOT NULL AND banned_until < ?", userId, now());
  const destroySession = (token) => db.run('DELETE FROM sessions WHERE id_hash = ?', sha256(token));
  const destroySessionHash = (userId, hash) => db.run('DELETE FROM sessions WHERE id_hash = ? AND user_id = ?', hash, userId);
  const destroyOtherSessions = (userId, keepHash) => db.run('DELETE FROM sessions WHERE user_id = ? AND id_hash != ?', userId, keepHash ?? '');
  const listSessions = (userId) => db.all('SELECT * FROM sessions WHERE user_id = ? AND mfa_pending = 0 AND expires_at > ? ORDER BY last_seen_at DESC', userId, now());

  function markLogin(userId, ip) {
    db.run('UPDATE users SET last_login_at = ?, last_login_ip = ?, last_seen_at = ? WHERE id = ?', now(), ip ?? null, now(), userId);
    db.run('DELETE FROM sessions WHERE expires_at < ?', now());
  }

  // ---- Почтовые токены: подтверждение и сброс пароля ----
  function issueEmailToken(userId, kind, ttlMs) {
    const token = randomToken(32);
    db.run('DELETE FROM email_tokens WHERE user_id = ? AND kind = ?', userId, kind);
    db.run('INSERT INTO email_tokens(token_hash, user_id, kind, expires_at) VALUES (?, ?, ?, ?)', sha256(token), userId, kind, now() + ttlMs);
    return token;
  }
  function consumeEmailToken(token, kind) {
    const row = db.get('SELECT * FROM email_tokens WHERE token_hash = ? AND kind = ?', sha256(String(token)), kind);
    if (!row || row.used_at || row.expires_at < now()) return null;
    db.run('UPDATE email_tokens SET used_at = ? WHERE token_hash = ?', now(), row.token_hash);
    return byId(row.user_id);
  }
  function sendVerification(u) {
    const token = issueEmailToken(u.id, 'verify', 48 * 3600 * 1000);
    mailer.send({ to: u.email, subject: 'Подтвердите почту — Abium Hub', text: `Здравствуйте, ${u.username}!\n\nПодтвердите адрес: ${config.siteUrl}/verify/${token}\n\nСсылка действует 48 часов.` });
  }
  function requestPasswordReset(login, ip) {
    const u = byLogin(login);
    if (!u) return; // ответ одинаковый — не раскрываем, есть ли аккаунт
    const token = issueEmailToken(u.id, 'reset', 3600 * 1000);
    mailer.send({ to: u.email, subject: 'Сброс пароля — Abium Hub', text: `Запрошен сброс пароля для ${u.username} (IP ${ip}).\n\nНовый пароль: ${config.siteUrl}/reset/${token}\n\nСсылка действует 1 час. Если это были не вы — просто проигнорируйте письмо.` });
  }
  async function resetPassword(token, password, ip) {
    const u = consumeEmailToken(token, 'reset');
    if (!u) throw new HttpError(400, 'Ссылка недействительна или устарела');
    await setPassword(u.id, password);
    db.run('DELETE FROM sessions WHERE user_id = ?', u.id);
    db.run('UPDATE users SET failed_logins = 0, locked_until = NULL, email_verified = 1 WHERE id = ?', u.id);
    audit.log('auth.password_reset', { actorId: u.id, targetType: 'user', targetId: u.id, ip });
    return u;
  }
  async function setPassword(userId, password) {
    db.run('UPDATE users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?', await hashPassword(password, pepper), now(), now(), userId);
  }
  async function changePassword(userId, current, next, keepSessionHash, ip) {
    const u = byId(userId);
    if (!(await verifyPassword(current, u.password_hash, pepper))) throw new HttpError(400, 'Текущий пароль неверный', { fields: { current: 'Текущий пароль неверный' } });
    await setPassword(userId, next);
    destroyOtherSessions(userId, keepSessionHash);
    audit.log('auth.password_changed', { actorId: userId, targetType: 'user', targetId: userId, ip });
    securityNotice(u, `Пароль аккаунта изменён${ip ? ` (IP ${ip})` : ''}. Все другие сеансы завершены. Если это были не вы — восстановите доступ через «Забыли пароль?».`);
  }
  const checkPassword = async (userId, password) => verifyPassword(password, byId(userId).password_hash, pepper);

  // ---- 2FA (TOTP) ----
  function beginTotp(userId) {
    const secret = newTotpSecret();
    db.run('UPDATE users SET totp_secret_enc = ?, totp_enabled = 0 WHERE id = ?', encrypt(secret, pepper), userId);
    return secret;
  }
  function pendingTotpSecret(userId) {
    const u = byId(userId);
    return u.totp_secret_enc && !u.totp_enabled ? decrypt(u.totp_secret_enc, pepper) : null;
  }
  function enableTotp(userId, code, ip) {
    const u = byId(userId);
    if (!u.totp_secret_enc) throw new HttpError(400, 'Сначала сгенерируйте ключ');
    const step = verifyTotp(decrypt(u.totp_secret_enc, pepper), code, 0);
    if (step == null) throw new HttpError(400, 'Код не подошёл. Проверьте время на телефоне.', { fields: { code: 'Код не подошёл' } });
    const codes = newBackupCodes();
    db.run('UPDATE users SET totp_enabled = 1, totp_last_step = ?, backup_codes = ? WHERE id = ?', step, JSON.stringify(codes.map((c) => sha256(c))), userId);
    audit.log('auth.2fa_enabled', { actorId: userId, targetType: 'user', targetId: userId, ip });
    return codes;
    securityNotice(u, 'Двухфакторная защита (2FA) включена. Сохраните резервные коды в надёжном месте.');
  }
  /** Проверка второго фактора: TOTP или одноразовый резервный код. */
  function verifySecondFactor(userId, code, ip) {
    const u = byId(userId);
    if (!u.totp_enabled) return true;
    const c = String(code ?? '').trim().toLowerCase();
    const step = verifyTotp(decrypt(u.totp_secret_enc, pepper), c, u.totp_last_step);
    if (step != null) { db.run('UPDATE users SET totp_last_step = ?, failed_logins = 0 WHERE id = ?', step, userId); return true; }
    const codes = JSON.parse(u.backup_codes);
    const idx = codes.indexOf(sha256(c));
    if (/^[0-9a-f]{5}-[0-9a-f]{5}$/.test(c) && idx >= 0) {
      codes.splice(idx, 1);
      db.run('UPDATE users SET backup_codes = ? WHERE id = ?', JSON.stringify(codes), userId);
      audit.log('auth.backup_code_used', { actorId: userId, targetType: 'user', targetId: userId, ip, meta: { left: codes.length } });
      return true;
    }
    return false;
  }
  /** Неверный код 2FA: считаем по аккаунту (не только по IP). После 5 ошибок — блокировка входа на 15 минут. */
  function noteSecondFactorFail(userId, ip) {
    const u = byId(userId);
    const fails = u.failed_logins + 1;
    const lock = fails >= MFA_LOCK_AFTER ? now() + LOCK_MS : null;
    db.run('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', lock ? 0 : fails, lock, userId);
    audit.log(lock ? 'auth.locked' : 'auth.login_failed', { targetType: 'user', targetId: userId, ip, meta: { stage: '2fa' } });
    if (lock) securityNotice(u, 'Вход в аккаунт заблокирован на 15 минут: подряд введено несколько неверных кодов 2FA. Если это были не вы — ваш пароль известен посторонним, смените его.');
    return !!lock;
  }
  /** Письмо и уведомление о важном действии с аккаунтом (пароль, 2FA, кошелёк). */
  function securityNotice(u, text) {
    try { securityHook?.(u, text); } catch { /* Telegram не критичен */ }
    try { mailer.send({ to: u.email, subject: 'Безопасность аккаунта — Abium Hub', text: `Здравствуйте, ${u.username}!\n\n${text}\n\nЕсли это были вы — ничего делать не нужно.\n\nAbium Hub` }); } catch { /* письмо не критично */ }
    db.run('INSERT INTO notifications(user_id, kind, actor_id, text, created_at) VALUES (?, ?, NULL, ?, ?)', u.id, 'system', text.slice(0, 300), now());
  }

  function disableTotp(userId, actorId, ip) {
    if (actorId === userId) securityNotice(byId(userId), 'Двухфакторная защита (2FA) отключена.');
    else securityNotice(byId(userId), 'Администратор сбросил двухфакторную защиту (2FA) вашего аккаунта. Включите её заново в разделе «Безопасность».');
    db.run("UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL, backup_codes = '[]', totp_last_step = 0 WHERE id = ?", userId);
    audit.log(actorId === userId ? 'auth.2fa_disabled' : 'admin.2fa_reset', { actorId, targetType: 'user', targetId: userId, ip });
  }
  /** Подтвердить сессию после второго фактора: старый токен уничтожается, выдаётся новый. */
  function promoteSession(oldToken, userId, { remember, ip, ua }) {
    destroySession(oldToken);
    return createSession(userId, { remember, ip, ua });
  }

  function updateProfile(userId, data) {
    automod.assertClean({ display_name: ['Отображаемое имя', data.display_name], location: ['Город', data.location], website: ['Сайт', data.website], bio: ['О себе', data.bio] }, { actorId: userId, where: 'profile' });
    db.run('UPDATE users SET display_name = ?, bio = ?, location = ?, website = ?, avatar_hue = ?, avatar_frame = ?, hide_balance = ?, hide_online = ?, updated_at = ? WHERE id = ?',
      data.display_name || null, data.bio, data.location, data.website, data.avatar_hue, data.avatar_frame ?? '', data.hide_balance ? 1 : 0, data.hide_online ? 1 : 0, now(), userId);
    const u = db.get('SELECT username FROM users WHERE id = ?', userId);
    if (u) setAvatarFrame(u.username, data.avatar_frame ?? '');
  }

  function verifyEmail(token) {
    const u = consumeEmailToken(token, 'verify');
    if (!u) return null;
    db.run('UPDATE users SET email_verified = 1 WHERE id = ?', u.id);
    return u;
  }

  return {
    byId, byName, searchByName, byLogin, register, authenticate, onSecurityNotice, createSession, sessionFromToken, touchSession, liftExpiredBan,
    destroySession, destroySessionHash, destroyOtherSessions, listSessions, markLogin, sendVerification,
    requestPasswordReset, resetPassword, setPassword, changePassword, checkPassword, beginTotp, pendingTotpSecret,
    enableTotp, verifySecondFactor, noteSecondFactorFail, securityNotice, disableTotp, promoteSession, updateProfile, verifyEmail,
  };
}
