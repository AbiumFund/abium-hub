import { categoryLabel } from '../services/userReports.js';
import express, { Router } from 'express';
import { z } from 'zod';
import QRCode from 'qrcode';
import { ethers } from 'ethers';

const CLAIM_IFACE = new ethers.Interface(['function claim(address to, uint256 amount, uint256 nonce, uint256 deadline, bytes signature)']);
import { requireUser } from '../middleware/auth.js';
import { parse, profileSchema, password as passwordRule } from '../lib/validate.js';
import { HttpError, clientIp, paginate, parseAbm, formatAbm, levelOf, notFound } from '../lib/util.js';
import { handleForm, wantsJson, intParam } from './helpers.js';
import { SUPPORT_CATEGORIES, supportCategoryLabel } from '../services/support.js';
import { ORDER_STATUS, formatCoin } from '../services/exchange.js';

export function cabinetRoutes({ telegram, support, userReports, db, users, ledger, forum, wallet, notifications, audit, settings, chain, limits, config, automod, media }) {
  const r = Router();
  r.use(requireUser);
  // Отметка присутствия: вкладка шлёт раз в минуту, сеанс обновляет last_seen_at.
  r.get('/ping', (req, res) => res.status(204).end());

  r.get('/', (req, res) => {
    const u = req.user;
    const history = ledger.history(u.id, { limit: 8 }).rows;
    const activity = forum.userActivity(u.id, u, 6);
    const rewardTotal = db.get("SELECT COALESCE(SUM(delta), 0) s FROM ledger WHERE user_id = ? AND kind = 'weekly_reward'", u.id).s;
    const earned30 = db.all(`SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') d, SUM(delta) s FROM ledger
      WHERE user_id = ? AND delta > 0 AND created_at > ? GROUP BY d ORDER BY d`, u.id, Date.now() - 30 * 86400000);
    const notif = notifications.list(u.id, { limit: 5 }).rows;
    res.page('me/overview', { title: 'Личный кабинет', history, activity, level: levelOf(u.reputation, u), rewardTotal, earned30, notif });
  });

  // ---------- Кошелёк и ABM ----------
  r.get('/wallet', async (req, res) => {
    if (req.user.wallet_address && chain.enabled && (!req.user.onchain_checked_at || Date.now() - req.user.onchain_checked_at > 60_000)) {
      await wallet.refreshBalance(req.user.id).catch(() => {});
      req.user = users.byId(req.user.id);
      res.locals.user = req.user;
    }
    const pg = paginate(ledger.history(req.user.id, { limit: 1 }).total, req.query.page, 20);
    const history = ledger.history(req.user.id, { limit: pg.perPage, offset: pg.offset }).rows;
    res.page('me/wallet', { title: 'Кошелёк ABM', history, pg, withdrawals: wallet.listFor(req.user.id), fields: {}, form: {} });
  });

  // Подробности операции: хэш, статус, транзакция в сети
  r.get('/wallet/op/:id', (req, res) => {
    const op = ledger.operation(req.user.id, intParam(req.params.id));
    if (!op) throw notFound('Операция не найдена');
    res.page('me/operation', { title: `Операция ${op.hash.slice(0, 10)}…`, op });
  });
  r.get('/wallet/status', (req, res) => res.set('Cache-Control', 'no-store').json({ address: db.get('SELECT wallet_address FROM users WHERE id = ?', req.user.id)?.wallet_address ?? null }));
  r.post('/wallet/challenge', limits.write, (req, res) => {
    res.json(wallet.challenge(req.user, String(req.body.address ?? '')));
  });
  r.post('/wallet/link', limits.write, async (req, res) => {
    const address = await wallet.link(req.user, req.body.nonce, req.body.signature, clientIp(req));
    res.json({ ok: true, address });
  });
  r.post('/wallet/unlink', (req, res) => {
    wallet.unlink(req.user, clientIp(req));
    res.flash('ok', 'Кошелёк отвязан');
    res.redirect('/me/wallet');
  });
  r.post('/wallet/refresh', limits.write, async (req, res) => {
    const bal = await wallet.refreshBalance(req.user.id);
    if (wantsJson(req)) return res.json({ balance: bal, text: formatAbm(bal ?? 0) });
    res.redirect('/me/wallet');
  });

  r.post('/wallet/send', limits.write, async (req, res) => {
    const to = users.byName(String(req.body.to ?? '').replace(/^@/, '').trim());
    const amount = parseAbm(req.body.amount);
    try {
      if (!to) throw new HttpError(400, 'Получатель не найден');
      if (!amount) throw new HttpError(400, 'Неверная сумма');
      if (!settings.get('tips_enabled')) throw new HttpError(403, 'Переводы временно отключены');
      if (req.user.totp_enabled && !users.verifySecondFactor(req.user.id, req.body.code, clientIp(req))) throw new HttpError(400, 'Неверный код 2FA');
      const memo = String(req.body.memo ?? '').trim().slice(0, 140);
      automod.assertClean({ memo: ['Комментарий', memo] }, { actorId: req.user.id, where: 'transfer' });
      ledger.transfer(req.user.id, to.id, amount, { memo, idemKey: req.body.idem ? `send:${req.user.id}:${String(req.body.idem).slice(0, 40)}` : null });
      notifications.push(to.id, { kind: 'tip', actorId: req.user.id, text: `@${req.user.username} перевёл(а) вам ${formatAbm(amount)} ABM${memo ? `: «${memo}»` : ''}` });
      audit.log('abm.tip', { actorId: req.user.id, targetType: 'user', targetId: to.id, ip: clientIp(req), meta: { amount, memo } });
      res.flash('ok', `Отправлено ${formatAbm(amount)} ABM пользователю @${to.username}`);
    } catch (err) {
      if ((err.status ?? 500) >= 500) throw err;
      res.flash('error', err.message);
    }
    res.redirect('/me/wallet');
  });

  r.post('/wallet/withdraw', limits.write, async (req, res) => {
    try {
      const amount = parseAbm(req.body.amount);
      if (!amount) throw new HttpError(400, 'Неверная сумма');
      if (req.user.totp_enabled && !users.verifySecondFactor(req.user.id, req.body.code, clientIp(req))) throw new HttpError(400, 'Неверный код 2FA');
      if (!req.user.totp_enabled && !(await users.checkPassword(req.user.id, String(req.body.password ?? '')))) throw new HttpError(400, 'Неверный пароль');
      wallet.requestWithdrawal(req.user, amount, clientIp(req));
      res.flash('ok', 'Заявка на вывод создана. Сумма зарезервирована до решения администратора.');
    } catch (err) {
      if ((err.status ?? 500) >= 500) throw err;
      res.flash('error', err.message);
    }
    res.redirect('/me/wallet#withdraw');
  });
  r.post('/wallet/withdraw/:id/cancel', (req, res) => {
    wallet.cancelWithdrawal(req.user, intParam(req.params.id));
    res.flash('ok', 'Заявка отменена, сумма возвращена');
    res.redirect('/me/wallet#withdraw');
  });
  r.get('/wallet/withdraw/:id/claim', (req, res) => {
    const w = db.get("SELECT * FROM withdrawals WHERE id = ? AND user_id = ? AND status = 'approved' AND signature IS NOT NULL", intParam(req.params.id), req.user.id);
    if (!w) throw notFound('Ваучер не найден');
    // Готовые calldata для claim(): браузеру не нужен ABI-кодировщик, он только отправляет транзакцию из кошелька пользователя.
    const data = CLAIM_IFACE.encodeFunctionData('claim', [w.address, BigInt(w.amount), BigInt(w.nonce), BigInt(w.deadline), w.signature]);
    res.json({ to: chain.publicInfo().rewardsAddress, from: w.address, data, chainId: config.chain.chainId, amount: String(w.amount) });
  });
  r.post('/wallet/withdraw/:id/claimed', async (req, res) => {
    await wallet.markClaimed(req.user, intParam(req.params.id), req.body.tx);
    res.json({ ok: true });
  });

  // ---------- Профиль ----------
  // Загрузка аватарки / шапки: тело запроса — сам файл (fetch с Content-Type изображения)
  const rawImage = express.raw({ type: ['image/*'], limit: '8mb' });
  const kindOf = (req) => { if (!['avatar', 'banner'].includes(req.params.kind)) throw notFound(); return req.params.kind; };
  r.post('/profile/:kind', limits.write, rawImage, async (req, res) => {
    kindOf(req);
    const name = await media.upload(req.user, req.params.kind, req.body, { ip: clientIp(req) });
    res.json({ ok: true, url: `/media/${name}` });
  });
  r.post('/profile/:kind/remove', (req, res) => {
    kindOf(req);
    media.clear(req.user.id, req.params.kind, { ip: clientIp(req) });
    res.flash('ok', req.params.kind === 'avatar' ? 'Аватар удалён' : 'Шапка удалена');
    res.redirect('/me/profile');
  });
  r.get('/profile', (req, res) => res.page('me/profile', { title: 'Профиль', form: req.user, fields: {} }));
  r.post('/profile', limits.write, async (req, res) => {
    await handleForm('me/profile', { title: 'Профиль' }, async () => {
      users.updateProfile(req.user.id, parse(profileSchema, req.body));
      res.flash('ok', 'Профиль сохранён');
      res.redirect('/me/profile');
    });
  });

  // ---------- Безопасность ----------
  const securityData = async (req) => {
    const pendingSecret = users.pendingTotpSecret(req.user.id);
    let qr = null;
    if (pendingSecret) {
      const uri = `otpauth://totp/${encodeURIComponent(`Abium Hub:${req.user.username}`)}?secret=${pendingSecret}&issuer=${encodeURIComponent('Abium Hub')}&algorithm=SHA1&digits=6&period=30`;
      qr = await QRCode.toDataURL(uri, { margin: 1, width: 220, color: { dark: '#0b1220', light: '#e8ecf4' } });
    }
    return {
      title: 'Безопасность', sessions: users.listSessions(req.user.id), currentHash: req.session.id_hash, pendingSecret, qr,
      backupLeft: JSON.parse(req.user.backup_codes).length, events: audit.list({ actorId: req.user.id, limit: 15, action: 'auth' }).rows, fields: {}, form: {},
    };
  };
  r.get('/security', async (req, res) => res.page('me/security', await securityData(req)));

  r.post('/security/password', limits.login, async (req, res) => {
    const data = await securityData(req);
    await handleForm('me/security', data, async () => {
      const d = parse(z.object({ current: z.string().min(1, 'Введите текущий пароль'), password: passwordRule, password2: z.string() })
        .refine((x) => x.password === x.password2, { message: 'Пароли не совпадают', path: ['password2'] }), req.body);
      await users.changePassword(req.user.id, d.current, d.password, req.session.id_hash, clientIp(req));
      res.flash('ok', 'Пароль изменён. Остальные сеансы завершены.');
      res.redirect('/me/security');
    });
  });

  r.post('/security/2fa/start', async (req, res) => {
    if (req.user.totp_enabled) throw new HttpError(400, '2FA уже включена');
    users.beginTotp(req.user.id);
    res.redirect('/me/security#twofa');
  });
  r.post('/security/2fa/enable', limits.login, async (req, res) => {
    const data = await securityData(req);
    await handleForm('me/security', data, async () => {
      const codes = users.enableTotp(req.user.id, req.body.code, clientIp(req));
      res.page('me/backup-codes', { title: 'Резервные коды', codes });
    });
  });
  r.post('/security/2fa/disable', limits.login, async (req, res) => {
    const data = await securityData(req);
    await handleForm('me/security', data, async () => {
      if (!(await users.checkPassword(req.user.id, String(req.body.password ?? '')))) throw new HttpError(400, 'Неверный пароль');
      if (!users.verifySecondFactor(req.user.id, req.body.code, clientIp(req))) throw new HttpError(400, 'Неверный код 2FA');
      users.disableTotp(req.user.id, req.user.id, clientIp(req));
      res.flash('ok', 'Двухфакторная защита отключена');
      res.redirect('/me/security');
    });
  });
  // ---------- Telegram-бот (DEV-31) ----------
  r.post('/telegram/link', limits.write, (req, res) => {
    if (!telegram?.enabled || !telegram.botName) throw new HttpError(503, 'Telegram-бот сейчас недоступен');
    res.json({ ok: true, ...telegram.createLinkToken(req.user.id) });
  });
  r.get('/telegram/state', (req, res) => {
    const u = db.get('SELECT telegram_id, telegram_username FROM users WHERE id = ?', req.user.id);
    res.set('Cache-Control', 'no-store').json({ linked: Boolean(u?.telegram_id), username: u?.telegram_username ?? null });
  });
  r.post('/telegram/unlink', (req, res) => {
    telegram?.unlink(req.user.id, { ip: clientIp(req) });
    res.flash('ok', 'Telegram отвязан');
    res.redirect('/me/security#telegram');
  });
  r.post('/telegram/notify', (req, res) => {
    telegram?.setNotify(req.user.id, req.body.on === '1');
    res.flash('ok', req.body.on === '1' ? 'Уведомления в Telegram включены' : 'Уведомления в Telegram выключены');
    res.redirect('/me/security#telegram');
  });

  r.post('/security/sessions/revoke-others', (req, res) => {
    users.destroyOtherSessions(req.user.id, req.session.id_hash);
    audit.log('auth.sessions_revoked', { actorId: req.user.id, targetType: 'user', targetId: req.user.id, ip: clientIp(req) });
    res.flash('ok', 'Все остальные сеансы завершены');
    res.redirect('/me/security');
  });
  r.post('/security/sessions/:hash/revoke', (req, res) => {
    users.destroySessionHash(req.user.id, String(req.params.hash));
    res.redirect('/me/security');
  });

  // ---------- Уведомления и закладки ----------
  r.get('/notifications', (req, res) => {
    const pg = paginate(notifications.list(req.user.id, { limit: 1 }).total, req.query.page, 30);
    const list = notifications.list(req.user.id, { limit: pg.perPage, offset: pg.offset }).rows;
    notifications.markAllRead(req.user.id);
    res.locals.unread = 0;
    res.page('me/notifications', { title: 'Уведомления', list, pg });
  });
  r.post('/notifications/read', (req, res) => {
    notifications.markAllRead(req.user.id);
    if (wantsJson(req)) return res.json({ ok: true });
    res.redirect('/me/notifications');
  });
  r.get('/bookmarks', (req, res) => res.page('me/bookmarks', { title: 'Закладки', rows: forum.bookmarks(req.user) }));
  r.get('/reports', (req, res) => res.page('me/reports', { title: 'Мои жалобы', rows: userReports.mine(req.user.id), categoryLabel }));

  // ---------- Поддержка (DEV-24) ----------
  const supportPage = (req, form = {}) => ({
    title: 'Поддержка', rows: support.listMine(req.user.id), orders: support.myOrders(req.user.id), categories: SUPPORT_CATEGORIES,
    categoryLabel: supportCategoryLabel, ORDER_STATUS, formatCoin, form,
  });
  r.get('/support', (req, res) => {
    const order = intParam(req.query.order);
    const form = order ? { category: 'order', order_id: order } : { category: SUPPORT_CATEGORIES.some((c) => c.key === req.query.category) ? req.query.category : '' };
    res.page('me/support', supportPage(req, form));
  });
  r.get('/support/new', (req, res) => res.redirect(`/me/support${req.query.order ? `?order=${intParam(req.query.order)}` : ''}#new`));
  r.post('/support', limits.write, (req, res) => handleForm('me/support', () => supportPage(req, req.body), () => {
    const id = support.create(req.user, { category: req.body.category, subject: req.body.subject, body: req.body.body, orderId: req.body.order_id }, { ip: clientIp(req) });
    res.flash('ok', `Обращение #${id} отправлено — команда ответит в уведомления и на почту`);
    res.redirect(`/me/support/${id}`);
  }));
  r.get('/support/:id', (req, res) => {
    const data = support.view(req.user, intParam(req.params.id));
    res.page('me/support-request', { title: `Обращение #${data.req.id}`, ...data, categoryLabel: supportCategoryLabel, ORDER_STATUS, formatCoin });
  });
  r.post('/support/:id/reply', limits.write, (req, res) => {
    const id = intParam(req.params.id);
    support.reply(req.user, id, req.body.body, { ip: clientIp(req) });
    res.redirect(`/me/support/${id}#sp-body`);
  });
  r.post('/support/:id/close', limits.write, (req, res) => {
    const id = intParam(req.params.id);
    support.close(req.user, id, { ip: clientIp(req) });
    res.flash('ok', 'Обращение закрыто');
    res.redirect(`/me/support/${id}`);
  });

  return r;
}
