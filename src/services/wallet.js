import { ethers } from 'ethers';
import { now } from '../db/index.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { HttpError, formatAbm } from '../lib/util.js';

const CHALLENGE_TTL = 10 * 60 * 1000;
const QR_LINK_TTL = 10 * 60 * 1000;
const CLAIM_TTL_SEC = 7 * 24 * 3600;

/**
 * Привязка EVM-кошелька (подпись сообщения в стиле EIP-4361 «Sign-In with Ethereum»)
 * и вывод внутренних ABM в сеть через подписанные ваучеры.
 */
export function createWallet({ db, config, chain, ledger, settings, notifications, audit, users }) {
  const host = new URL(config.siteUrl).host;

  function challenge(user, rawAddress) {
    if (!ethers.isAddress(rawAddress)) throw new HttpError(400, 'Неверный адрес кошелька');
    const address = ethers.getAddress(rawAddress);
    const taken = db.get('SELECT id FROM users WHERE wallet_address = ? AND id != ?', address, user.id);
    if (taken) throw new HttpError(409, 'Этот кошелёк уже привязан к другому аккаунту');
    const nonce = randomToken(16);
    const issued = new Date().toISOString();
    const message = `${host} просит подписать вход кошельком:\n${address}\n\nПривязка кошелька к аккаунту @${user.username} на Abium Hub. Подпись бесплатна и не отправляет транзакцию.\n\nURI: ${config.siteUrl}\nVersion: 1\nChain ID: ${config.chain.chainId}\nNonce: ${nonce}\nIssued At: ${issued}`;
    db.run('DELETE FROM wallet_challenges WHERE user_id = ? OR expires_at < ?', user.id, now());
    db.run('INSERT INTO wallet_challenges(nonce, user_id, address, message, expires_at) VALUES (?, ?, ?, ?, ?)', nonce, user.id, address, message, now() + CHALLENGE_TTL);
    return { nonce, message, address };
  }

  async function link(user, nonce, signature, ip) {
    const ch = db.get('SELECT * FROM wallet_challenges WHERE nonce = ? AND user_id = ?', String(nonce), user.id);
    if (!ch || ch.expires_at < now()) throw new HttpError(400, 'Запрос подписи устарел — попробуйте ещё раз');
    db.run('DELETE FROM wallet_challenges WHERE nonce = ?', ch.nonce);
    let recovered;
    try { recovered = ethers.verifyMessage(ch.message, String(signature)); } catch { throw new HttpError(400, 'Подпись не читается'); }
    if (recovered !== ch.address) throw new HttpError(400, 'Подпись сделана другим кошельком');
    try {
      db.run('UPDATE users SET wallet_address = ?, wallet_linked_at = ?, onchain_balance = 0, onchain_checked_at = NULL WHERE id = ?', ch.address, now(), user.id);
    } catch { throw new HttpError(409, 'Этот кошелёк уже привязан к другому аккаунту'); }
    audit.log('wallet.linked', { actorId: user.id, targetType: 'user', targetId: user.id, ip, meta: { address: ch.address } });
    users?.securityNotice(user, `К аккаунту привязан кошелёк ${ch.address}. Вывод на новый кошелёк станет доступен через ${settings.get('withdraw_wallet_cooldown_hours')} ч.`);
    await refreshBalance(user.id).catch(() => {});
    return ch.address;
  }

  // ---------- Персональный QR: привязка кошелька с телефона без входа на сайт ----------
  // В QR — одноразовая ссылка на 10 минут, выданная вошедшему пользователю. В базе хранится только хеш.
  function issueLinkToken(user) {
    if (user.wallet_address) throw new HttpError(409, 'Кошелёк уже привязан');
    const token = randomToken(24);
    db.run('DELETE FROM wallet_link_tokens WHERE expires_at < ?', now());
    // Не больше трёх живых кодов на человека (страница обновляет QR, пока открыта)
    db.run('DELETE FROM wallet_link_tokens WHERE user_id = ? AND token_hash NOT IN (SELECT token_hash FROM wallet_link_tokens WHERE user_id = ? ORDER BY expires_at DESC LIMIT 2)', user.id, user.id);
    db.run('INSERT INTO wallet_link_tokens(token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256(token), user.id, now() + QR_LINK_TTL);
    return token;
  }
  function userByLinkToken(token) {
    const row = db.get('SELECT user_id FROM wallet_link_tokens WHERE token_hash = ? AND expires_at > ?', sha256(String(token)), now());
    const u = row && db.get("SELECT * FROM users WHERE id = ? AND status = 'active'", row.user_id);
    if (!u) throw new HttpError(410, 'Код устарел или уже использован. Обновите страницу на компьютере и отсканируйте новый QR.');
    if (u.wallet_address) throw new HttpError(409, `К аккаунту @${u.username} уже привязан кошелёк`);
    return u;
  }
  const userForLinkToken = (token) => { const u = userByLinkToken(token); return { username: u.username }; };
  const challengeByToken = (token, address) => challenge(userByLinkToken(token), address);
  async function linkByToken(token, nonce, signature, ip) {
    const u = userByLinkToken(token);
    const address = await link(u, nonce, signature, ip);
    db.run('DELETE FROM wallet_link_tokens WHERE user_id = ?', u.id);
    audit.log('wallet.linked_qr', { actorId: u.id, targetType: 'user', targetId: u.id, ip, meta: { address } });
    return { address, username: u.username };
  }

  function unlink(user, ip) {
    const pending = db.get("SELECT 1 FROM withdrawals WHERE user_id = ? AND status IN ('pending','approved')", user.id);
    if (pending) throw new HttpError(400, 'Сначала завершите или отмените активные выводы');
    db.run('UPDATE users SET wallet_address = NULL, wallet_linked_at = NULL, onchain_balance = 0 WHERE id = ?', user.id);
    audit.log('wallet.unlinked', { actorId: user.id, targetType: 'user', targetId: user.id, ip, meta: { address: user.wallet_address } });
  }

  async function refreshBalance(userId) {
    const u = db.get('SELECT wallet_address FROM users WHERE id = ?', userId);
    if (!u?.wallet_address || !chain.enabled) return null;
    const bal = await chain.balanceOf(u.wallet_address);
    db.run('UPDATE users SET onchain_balance = ?, onchain_checked_at = ? WHERE id = ?', bal, now(), userId);
    return bal;
  }

  function requestWithdrawal(user, amount, ip) {
    if (!settings.get('withdraw_enabled')) throw new HttpError(403, 'Вывод временно отключён');
    if (!user.wallet_address) throw new HttpError(400, 'Сначала привяжите кошелёк');
    if (amount < settings.get('withdraw_min')) throw new HttpError(400, `Минимальная сумма вывода — ${formatAbm(settings.get('withdraw_min'))} ABM`);
    const ageDays = (now() - user.created_at) / 86400000;
    const minAge = settings.get('withdraw_min_account_age_days');
    if (ageDays < minAge && user.role !== 'admin') throw new HttpError(403, `Вывод доступен через ${minAge} дн. после регистрации`);
    if (settings.get('withdraw_require_2fa') && !user.totp_enabled) throw new HttpError(403, 'Для вывода включите двухфакторную защиту (Безопасность → 2FA)');
    const coolH = settings.get('withdraw_wallet_cooldown_hours');
    if (coolH > 0 && user.wallet_linked_at && now() - user.wallet_linked_at < coolH * 3600_000) {
      throw new HttpError(403, `Кошелёк привязан недавно: вывод на него станет доступен через ${Math.ceil((user.wallet_linked_at + coolH * 3600_000 - now()) / 3600_000)} ч. Это защита на случай, если кошелёк привязал кто-то другой.`);
    }
    const dayMax = settings.get('withdraw_daily_max');
    const day = db.get("SELECT COALESCE(SUM(amount), 0) s FROM withdrawals WHERE user_id = ? AND created_at > ? AND status != 'rejected'", user.id, now() - 86400_000).s;
    if (dayMax > 0 && day + amount > dayMax) throw new HttpError(429, `Лимит вывода — ${formatAbm(dayMax)} ABM за сутки. Сегодня доступно ещё ${formatAbm(Math.max(0, dayMax - day))} ABM.`);
    const open = db.get("SELECT COUNT(*) c FROM withdrawals WHERE user_id = ? AND status = 'pending'", user.id).c;
    if (open >= 3) throw new HttpError(429, 'Не больше трёх заявок на рассмотрении одновременно');
    return db.tx(() => {
      const r = db.run('INSERT INTO withdrawals(user_id, amount, address, created_at) VALUES (?, ?, ?, ?)', user.id, amount, user.wallet_address, now());
      const id = Number(r.lastInsertRowid);
      ledger.apply(user.id, -amount, 'withdraw_hold', { ref: `withdrawal:${id}`, idemKey: `withdraw:hold:${id}` });
      audit.log('abm.withdraw_requested', { actorId: user.id, targetType: 'withdrawal', targetId: id, ip, meta: { amount, address: user.wallet_address } });
      return id;
    });
  }

  function cancelWithdrawal(user, id) {
    const w = db.get("SELECT * FROM withdrawals WHERE id = ? AND user_id = ? AND status = 'pending'", id, user.id);
    if (!w) throw new HttpError(404, 'Заявка не найдена');
    db.tx(() => {
      db.run("UPDATE withdrawals SET status = 'rejected', admin_note = 'Отменено пользователем', decided_at = ? WHERE id = ?", now(), id);
      ledger.apply(user.id, w.amount, 'withdraw_refund', { ref: `withdrawal:${id}`, idemKey: `withdraw:refund:${id}` });
    });
  }

  async function approveWithdrawal(admin, id, note, ip) {
    const w = db.get("SELECT * FROM withdrawals WHERE id = ? AND status = 'pending'", id);
    if (!w) throw new HttpError(404, 'Заявка не найдена или уже обработана');
    if (chain.native) {
      const claim = db.run("UPDATE withdrawals SET status = 'approved', admin_id = ?, admin_note = ?, decided_at = ? WHERE id = ? AND status = 'pending'", admin.id, note ?? '', now(), id);
      if (!claim.changes) throw new HttpError(409, 'Заявку уже обработал другой администратор');
      let hash;
      try { hash = await chain.payout({ to: w.address, amount: w.amount, id: w.id }); } catch (e) {
        db.run("UPDATE withdrawals SET status = 'pending', admin_id = NULL, decided_at = NULL WHERE id = ?", id);
        throw new HttpError(502, `Сеть Abium отклонила выплату: ${e.shortMessage || e.message}`);
      }
      db.run('UPDATE withdrawals SET tx_hash = ?, nonce = ? WHERE id = ?', hash, String(w.id), id);
      notifications.push(w.user_id, { kind: 'withdrawal', actorId: admin.id, text: `Вывод ${formatAbm(w.amount)} ABM одобрен и отправлен в сеть Abium. Зачисление — через несколько секунд.` });
      audit.log('admin.withdraw_approved', { actorId: admin.id, targetType: 'withdrawal', targetId: id, ip, meta: { amount: w.amount, tx: hash } });
      return;
    }
    const deadline = Math.floor(now() / 1000) + CLAIM_TTL_SEC;
    const signature = await chain.signClaim({ to: w.address, amount: w.amount, nonce: w.id, deadline });
    const r = db.run("UPDATE withdrawals SET status = 'approved', nonce = ?, deadline = ?, signature = ?, admin_id = ?, admin_note = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
      String(w.id), deadline, signature, admin.id, note ?? '', now(), id);
    if (!r.changes) throw new HttpError(409, 'Заявку уже обработал другой администратор');
    notifications.push(w.user_id, { kind: 'withdrawal', actorId: admin.id, text: signature
      ? `Вывод ${formatAbm(w.amount)} ABM одобрен — заберите токены в кабинете (кнопка «Получить в кошелёк»).`
      : `Вывод ${formatAbm(w.amount)} ABM одобрен — токены будут отправлены на ваш кошелёк вручную.` });
    audit.log('admin.withdraw_approved', { actorId: admin.id, targetType: 'withdrawal', targetId: id, ip, meta: { amount: w.amount, signed: !!signature } });
  }

  function rejectWithdrawal(admin, id, note, ip) {
    const w = db.get("SELECT * FROM withdrawals WHERE id = ? AND status = 'pending'", id);
    if (!w) throw new HttpError(404, 'Заявка не найдена или уже обработана');
    db.tx(() => {
      db.run("UPDATE withdrawals SET status = 'rejected', admin_id = ?, admin_note = ?, decided_at = ? WHERE id = ?", admin.id, note ?? '', now(), id);
      ledger.apply(w.user_id, w.amount, 'withdraw_refund', { ref: `withdrawal:${id}`, idemKey: `withdraw:refund:${id}` });
    });
    notifications.push(w.user_id, { kind: 'withdrawal', actorId: admin.id, text: `Вывод ${formatAbm(w.amount)} ABM отклонён${note ? `: ${note}` : ''}. Сумма возвращена на баланс.` });
    audit.log('admin.withdraw_rejected', { actorId: admin.id, targetType: 'withdrawal', targetId: id, ip, meta: { amount: w.amount, note } });
  }

  /** Отметка «получено» — после того как контракт подтвердил использование ваучера. */
  async function markClaimed(user, id, txHash) {
    const w = db.get("SELECT * FROM withdrawals WHERE id = ? AND user_id = ? AND status = 'approved'", id, user.id);
    if (!w) throw new HttpError(404, 'Заявка не найдена');
    if (chain.enabled && !(await chain.isClaimed(w.id))) throw new HttpError(400, 'Контракт ещё не подтвердил получение — подождите пару блоков');
    db.run("UPDATE withdrawals SET status = 'claimed', tx_hash = ? WHERE id = ?", /^0x[0-9a-fA-F]{64}$/.test(txHash ?? '') ? txHash : null, id);
  }

  const listFor = (userId) => db.all('SELECT * FROM withdrawals WHERE user_id = ? ORDER BY id DESC LIMIT 50', userId);

  return { challenge, link, issueLinkToken, userForLinkToken, challengeByToken, linkByToken, unlink, refreshBalance, requestWithdrawal, cancelWithdrawal, approveWithdrawal, rejectWithdrawal, markClaimed, listFor };
}
