import { Router } from 'express';
import { z } from 'zod';
import { requireRole, requireAdmin2fa } from '../middleware/auth.js';
import { SETTING_DEFS } from '../services/settings.js';
import { HttpError, clientIp, paginate, parseAbm, formatAbm, notFound, slugify, canActOn } from '../lib/util.js';
import { intParam } from './helpers.js';
import { now } from '../db/index.js';
import { roleKey, ROLE_LABELS } from '../lib/view.js';
import { categoryLabel, verdictText } from '../services/userReports.js';
import { ticketRoutes } from './tickets.js';
import { OPERATOR_FIELDS, DICTS, SEVERITIES } from '../services/content.js';
import { ASSETS, ASSET_KEYS, ORDER_STATUS, formatUsd, formatCoin } from '../services/exchange.js';
import { supportCategoryLabel, SUPPORT_STATUS } from '../services/support.js';

export function adminRoutes(ctx) {
  const { db, users, ledger, forum, wallet, notifications, audit, settings, mailer, chain, config, userReports } = ctx;
  const r = Router();
  r.use(requireRole('admin', 'moderator'), requireAdmin2fa(config));
  const adminOnly = requireRole('admin');
  r.use('/tickets', ticketRoutes(ctx));
  // Администраторы равны между собой и на сайте друг друга не трогают: назначать и снимать админов,
  // менять им баланс, 2FA, фото и уровень можно только командой на сервере (npm run admin:role).
  // Так взломанный админ-аккаунт не сможет захватить платформу или выгнать остальных.
  const protectAdmin = (req, target) => {
    if (target.role === 'admin' && target.id !== req.user.id) throw new HttpError(403, 'Действия над другим администратором выполняются только на сервере');
  };
  // Иерархия: модератор и разработчик не трогают главного разработчика, главный — администраторов и т.д.
  const protectRank = (req, target) => {
    protectAdmin(req, target);
    if (!canActOn(req.user, target)) throw new HttpError(403, 'Нельзя выполнять это действие над участником с равной или более высокой ролью');
  };
  const ip = (req) => clientIp(req);

  r.get('/', async (req, res) => {
    const stats = forum.stats();
    const counts = db.get(`SELECT
      (SELECT COUNT(*) FROM reports WHERE status = 'open') + (SELECT COUNT(*) FROM user_reports WHERE status = 'open') reports,
      (SELECT COUNT(*) FROM withdrawals WHERE status = 'pending') withdrawals,
      (SELECT COALESCE(SUM(amount), 0) FROM withdrawals WHERE status = 'pending') withdraw_sum,
      (SELECT COUNT(*) FROM users WHERE created_at > ?) new_users,
      (SELECT COUNT(*) FROM posts WHERE created_at > ?) new_posts,
      (SELECT COUNT(*) FROM users WHERE status = 'banned') banned,
      (SELECT COUNT(*) FROM users WHERE totp_enabled = 1) with2fa,
      (SELECT COUNT(*) FROM users WHERE wallet_address IS NOT NULL) wallets,
      (SELECT COALESCE(SUM(amount), 0) FROM withdrawals WHERE status IN ('approved','claimed')) withdrawn`, now() - 86400000, now() - 86400000);
    const days = db.all(`SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') d, COUNT(*) c FROM posts WHERE created_at > ? GROUP BY d ORDER BY d`, now() - 14 * 86400000);
    const signups = db.all(`SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') d, COUNT(*) c FROM users WHERE created_at > ? GROUP BY d ORDER BY d`, now() - 14 * 86400000);
    const recent = audit.list({ limit: 10 }).rows;
    const mismatches = ledger.reconcile();
    res.page('admin/dashboard', { title: 'Админ-панель', stats, counts, days, signups, recent, mismatches, tokenStats: await chain.tokenStats(), canSign: chain.canSignClaims });
  });

  // ---------- Пользователи ----------
  r.get('/users', (req, res) => {
    const q = String(req.query.q ?? '').trim().slice(0, 60);
    const role = ['user', 'moderator', 'developer', 'lead_developer', 'admin'].includes(req.query.role) ? req.query.role : '';
    const status = ['active', 'banned'].includes(req.query.status) ? req.query.status : '';
    const where = []; const params = [];
    if (q) { where.push('(username LIKE ? OR email LIKE ? OR wallet_address LIKE ? OR CAST(id AS TEXT) = ?)'); const l = `%${q.replace(/[%_]/g, '')}%`; params.push(l, l, l, q); }
    if (role === 'developer' || role === 'lead_developer') { where.push("role = 'moderator' AND dev_rank = ?"); params.push(role === 'lead_developer' ? 2 : 1); }
    else if (role === 'moderator') where.push("role = 'moderator' AND dev_rank = 0");
    else if (role) { where.push('role = ?'); params.push(role); }
    if (status) { where.push('status = ?'); params.push(status); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const sort = { new: 'id DESC', balance: 'balance DESC', rep: 'reputation DESC', seen: 'last_seen_at DESC' }[req.query.sort] ?? 'id DESC';
    const total = db.prepare(`SELECT COUNT(*) c FROM users ${w}`).get(...params).c;
    const pg = paginate(total, req.query.page, 30);
    const rows = db.prepare(`SELECT * FROM users ${w} ORDER BY ${sort} LIMIT ? OFFSET ?`).all(...params, pg.perPage, pg.offset);
    res.page('admin/users', { title: 'Пользователи', rows, pg, q, role, status, sort: req.query.sort ?? 'new' });
  });

  const loadUser = (req) => { const u = users.byId(intParam(req.params.id)); if (!u) throw notFound('Пользователь не найден'); return u; };

  r.get('/users/:id', (req, res) => {
    const target = loadUser(req);
    res.page('admin/user', {
      title: `@${target.username}`, target,
      // Деньги участника (баланс, кошелёк, операции, выводы) видит только администратор
      history: req.user.role === 'admin' ? ledger.history(target.id, { limit: 30 }).rows : [],
      sessions: users.listSessions(target.id),
      events: audit.list({ actorId: target.id, limit: 30 }).rows,
      withdrawals: req.user.role === 'admin' ? wallet.listFor(target.id) : [],
      posts: forum.userActivity(target.id, req.user, 10),
    });
  });

  r.post('/users/:id/role', adminOnly, (req, res) => {
    const target = loadUser(req);
    const choice = z.enum(['user', 'moderator', 'developer', 'lead_developer', 'admin']).parse(req.body.role);
    // Разработчики — модераторы по правам, отличаются рангом (хромированная плашка, у главного — галочка).
    const role = choice === 'developer' || choice === 'lead_developer' ? 'moderator' : choice;
    const devRank = choice === 'lead_developer' ? 2 : choice === 'developer' ? 1 : 0;
    if (target.id === req.user.id) throw new HttpError(400, 'Нельзя менять собственную роль');
    if (role === 'admin' || target.role === 'admin') throw new HttpError(403, 'Назначать и снимать администраторов можно только на сервере: npm run admin:role');
    const from = roleKey(target.role, target.dev_rank);
    db.run('UPDATE users SET role = ?, dev_rank = ?, updated_at = ? WHERE id = ?', role, devRank, now(), target.id);
    audit.log('admin.role_changed', { actorId: req.user.id, targetType: 'user', targetId: target.id, ip: ip(req), meta: { from, to: choice } });
    if (from !== choice) notifications.push(target.id, { kind: 'system', actorId: req.user.id, text: `Ваша роль изменена: ${ROLE_LABELS[choice]}` });
    res.flash('ok', `Роль @${target.username}: ${ROLE_LABELS[choice]}`);
    res.redirect(`/admin/users/${target.id}`);
  });

  r.post('/users/:id/ban', (req, res) => {
    const target = loadUser(req);
    if (target.id === req.user.id) throw new HttpError(400, 'Нельзя заблокировать самого себя');
    if (target.role === 'admin' || (target.role === 'moderator' && req.user.role !== 'admin')) throw new HttpError(403, 'Нельзя заблокировать члена команды');
    protectRank(req, target);
    const days = Number.parseInt(req.body.days, 10);
    const until = Number.isFinite(days) && days > 0 ? now() + days * 86400000 : null;
    const reason = String(req.body.reason ?? '').trim().slice(0, 300) || 'Нарушение правил';
    db.run("UPDATE users SET status = 'banned', ban_reason = ?, banned_until = ? WHERE id = ?", reason, until, target.id);
    // Сессии не удаляем: при следующем запросе участник увидит экран блокировки с причиной и сроком.
    audit.log('admin.user_banned', { actorId: req.user.id, targetType: 'user', targetId: target.id, ip: ip(req), meta: { reason, days: days || 'навсегда' } });
    res.flash('ok', `@${target.username} заблокирован`);
    res.redirect(`/admin/users/${target.id}`);
  });
  r.post('/users/:id/unban', (req, res) => {
    const target = loadUser(req);
    protectRank(req, target);
    db.run("UPDATE users SET status = 'active', ban_reason = NULL, banned_until = NULL WHERE id = ?", target.id);
    audit.log('admin.user_unbanned', { actorId: req.user.id, targetType: 'user', targetId: target.id, ip: ip(req) });
    res.flash('ok', `@${target.username} разблокирован`);
    res.redirect(`/admin/users/${target.id}`);
  });

  r.post('/users/:id/balance', adminOnly, (req, res) => {
    const target = loadUser(req);
    protectAdmin(req, target);
    const amount = parseAbm(req.body.amount);
    const reason = String(req.body.reason ?? '').trim().slice(0, 200);
    if (!amount) throw new HttpError(400, 'Неверная сумма');
    if (reason.length < 3) throw new HttpError(400, 'Укажите причину корректировки');
    const delta = req.body.direction === 'debit' ? -amount : amount;
    ledger.apply(target.id, delta, 'admin_adjust', { memo: reason, ref: `admin:${req.user.id}` });
    notifications.push(target.id, { kind: 'abm', actorId: req.user.id, text: `Администратор ${delta > 0 ? 'начислил' : 'списал'} ${formatAbm(amount)} ABM: ${reason}` });
    audit.log('admin.balance_adjusted', { actorId: req.user.id, targetType: 'user', targetId: target.id, ip: ip(req), meta: { delta, reason } });
    res.flash('ok', `Баланс @${target.username} изменён на ${formatAbm(delta, { sign: true })} ABM`);
    res.redirect(`/admin/users/${target.id}`);
  });

  r.post('/users/:id/reset-2fa', adminOnly, (req, res) => {
    const target = loadUser(req);
    protectAdmin(req, target);
    users.disableTotp(target.id, req.user.id, ip(req));
    res.flash('ok', '2FA сброшена');
    res.redirect(`/admin/users/${target.id}`);
  });
  // Модерация фото: удалить аватар или шапку (модераторы тоже могут)
  r.post('/users/:id/media/:kind/remove', (req, res) => {
    const target = loadUser(req);
    if (!['avatar', 'banner'].includes(req.params.kind)) throw new HttpError(404, 'Не найдено');
    protectRank(req, target);
    ctx.media.clear(target.id, req.params.kind, { actorId: req.user.id, ip: ip(req) });
    notifications.push(target.id, { kind: 'system', actorId: req.user.id, text: `Модератор удалил ${req.params.kind === 'avatar' ? 'ваш аватар' : 'шапку вашего профиля'}: изображение нарушает правила сообщества` });
    res.flash('ok', 'Изображение удалено');
    res.redirect(`/admin/users/${target.id}`);
  });
  // Особый уровень и звание (например, «Ур. 100 · Профессионал»)
  r.post('/users/:id/level', adminOnly, (req, res) => {
    const target = loadUser(req);
    protectAdmin(req, target);
    const d = z.object({ level: z.union([z.literal(''), z.coerce.number().int().min(1).max(999)]), title: z.string().trim().max(32).default('') }).parse(req.body);
    ctx.automod.assertClean({ title: ['Звание', d.title] }, { actorId: req.user.id, where: 'level' });
    db.run('UPDATE users SET level_override = ?, custom_title = ? WHERE id = ?', d.level === '' ? null : d.level, d.title || null, target.id);
    audit.log('admin.level_set', { actorId: req.user.id, targetType: 'user', targetId: target.id, ip: ip(req), meta: { level: d.level || 'авто', title: d.title } });
    res.flash('ok', d.level === '' ? 'Уровень снова считается по репутации' : `Уровень @${target.username}: ${d.level} · ${d.title || 'Профессионал'}`);
    res.redirect(`/admin/users/${target.id}`);
  });
  r.post('/users/:id/revoke-sessions', (req, res) => {
    const target = loadUser(req);
    protectRank(req, target);
    db.run('DELETE FROM sessions WHERE user_id = ?', target.id);
    audit.log('admin.sessions_revoked', { actorId: req.user.id, targetType: 'user', targetId: target.id, ip: ip(req) });
    res.flash('ok', 'Все сеансы пользователя завершены');
    res.redirect(`/admin/users/${target.id}`);
  });
  r.post('/users/:id/verify-email', adminOnly, (req, res) => {
    const target = loadUser(req);
    db.run('UPDATE users SET email_verified = 1 WHERE id = ?', target.id);
    res.redirect(`/admin/users/${target.id}`);
  });

  // ---------- Жалобы ----------
  r.get('/reports', (req, res) => {
    const status = ['open', 'resolved', 'dismissed'].includes(req.query.status) ? req.query.status : 'open';
    const kind = req.query.kind === 'posts' ? 'posts' : 'users';
    const openCounts = {
      users: userReports.openCount(),
      posts: db.get("SELECT COUNT(*) c FROM reports WHERE status = 'open'").c,
    };
    if (kind === 'users') {
      return res.page('admin/reports', { title: 'Жалобы', kind, status, openCounts, rows: [], userRows: userReports.list(status), categoryLabel });
    }
    const rows = db.all(`SELECT r.*, p.body_md, p.deleted post_deleted, p.thread_id, p.user_id author_id, a.username author, u.username reporter, t.title thread_title
      FROM reports r JOIN posts p ON p.id = r.post_id JOIN threads t ON t.id = p.thread_id JOIN users a ON a.id = p.user_id JOIN users u ON u.id = r.reporter_id
      WHERE r.status = ? ORDER BY r.id DESC LIMIT 100`, status);
    res.page('admin/reports', { title: 'Жалобы', kind, status, openCounts, rows, userRows: [], categoryLabel });
  });
  r.post('/reports/:id', (req, res) => {
    const rep = db.get('SELECT * FROM reports WHERE id = ?', intParam(req.params.id));
    if (!rep) throw notFound();
    const action = String(req.body.action);
    if (action === 'delete') forum.deletePost(req.user, rep.post_id, ip(req));
    const status = action === 'dismiss' ? 'dismissed' : 'resolved';
    const note = String(req.body.comment ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 1000);
    const reporters = db.all("SELECT reporter_id FROM reports WHERE post_id = ? AND status = 'open'", rep.post_id);
    db.run('UPDATE reports SET status = ?, resolved_by = ?, resolved_at = ?, admin_comment = ? WHERE post_id = ? AND status = \'open\'', status, req.user.id, now(), note || null, rep.post_id);
    for (const x of reporters) notifications.push(x.reporter_id, { kind: 'report', actorId: null, text: verdictText(`на сообщение #${rep.post_id}`, status, note) });
    audit.log('mod.report_closed', { actorId: req.user.id, targetType: 'post', targetId: rep.post_id, ip: ip(req), meta: { action, comment: Boolean(note) } });
    res.flash('ok', 'Жалоба обработана — авторам жалоб отправлен ответ');
    res.redirect('/admin/reports?kind=posts');
  });

  r.post('/user-reports/:id', (req, res) => {
    const action = String(req.body.action);
    userReports.close(req.user, intParam(req.params.id), action, { ip: ip(req), comment: req.body.comment });
    res.flash('ok', action === 'dismiss' ? 'Жалоба отклонена — автору отправлен ответ' : 'Жалоба подтверждена — автору отправлен ответ');
    res.redirect('/admin/reports?kind=users');
  });

  // ---------- Поддержка (DEV-24): заказы и кошелёк — только админы ----------
  r.get('/support', (req, res) => {
    const status = ['open', 'answered', 'closed'].includes(req.query.status) ? req.query.status : 'open';
    res.page('admin/support', { title: 'Поддержка', status, rows: ctx.support.listStaff(req.user, status), counts: ctx.support.staffCounts(req.user), categoryLabel: supportCategoryLabel });
  });
  r.get('/support/:id', (req, res) => {
    const data = ctx.support.view(req.user, intParam(req.params.id), { asStaff: true });
    res.page('admin/support-request', { title: `Обращение #${data.req.id}`, ...data, categoryLabel: supportCategoryLabel, SUPPORT_STATUS, ORDER_STATUS, formatCoin });
  });
  r.post('/support/:id/reply', (req, res) => {
    const id = intParam(req.params.id);
    ctx.support.reply(req.user, id, req.body.body, { asStaff: true, ip: ip(req) });
    res.flash('ok', 'Ответ отправлен — участник получит уведомление и письмо');
    res.redirect(`/admin/support/${id}`);
  });
  r.post('/support/:id/close', (req, res) => {
    const id = intParam(req.params.id);
    ctx.support.close(req.user, id, { asStaff: true, ip: ip(req) });
    res.flash('ok', 'Обращение закрыто');
    res.redirect('/admin/support');
  });

  /** Фото к жалобам — только для команды, не через публичный /media. */
  r.get('/report-media/:file', (req, res) => {
    const file = userReports.imagePath(String(req.params.file));
    if (!file) throw notFound();
    res.set({ 'Content-Type': 'image/webp', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'", 'Cache-Control': 'private, no-store' });
    res.sendFile(file, (err) => { if (err && !res.headersSent) res.status(404).end(); });
  });

  // ---------- Выводы ----------
  r.get('/withdrawals', adminOnly, (req, res) => {
    const status = ['pending', 'approved', 'rejected', 'claimed'].includes(req.query.status) ? req.query.status : 'pending';
    const rows = db.all(`SELECT w.*, u.username, u.created_at user_created_at, u.post_count, u.reputation, a.username admin
      FROM withdrawals w JOIN users u ON u.id = w.user_id LEFT JOIN users a ON a.id = w.admin_id WHERE w.status = ? ORDER BY w.id DESC LIMIT 200`, status);
    res.page('admin/withdrawals', { title: 'Выводы ABM', rows, status, canSign: chain.canSignClaims });
  });
  r.post('/withdrawals/:id', adminOnly, async (req, res) => {
    const id = intParam(req.params.id);
    const note = String(req.body.note ?? '').trim().slice(0, 300);
    if (req.body.action === 'approve') await wallet.approveWithdrawal(req.user, id, note, ip(req));
    else wallet.rejectWithdrawal(req.user, id, note, ip(req));
    res.flash('ok', req.body.action === 'approve' ? 'Вывод одобрен' : 'Вывод отклонён, средства возвращены');
    res.redirect('/admin/withdrawals');
  });

  // ---------- Разделы форума ----------
  r.get('/categories', (req, res) => {
    res.page('admin/categories', { title: 'Разделы форума', rows: forum.categories(req.user), edit: forum.categoryById(intParam(req.query.edit)) ?? null });
  });
  r.post('/categories', adminOnly, (req, res) => {
    const d = z.object({
      id: z.coerce.number().int().optional(),
      title: z.string().trim().min(2).max(60),
      slug: z.string().trim().max(40).optional().default(''),
      description: z.string().trim().max(300).default(''),
      icon: z.enum(['chat', 'megaphone', 'coin', 'server', 'code', 'bulb', 'help', 'shield', 'coffee', 'star', 'book', 'users']).default('chat'),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#5b8cff'),
      position: z.coerce.number().int().min(0).max(999).default(0),
      min_abm: z.string().optional().default('0'),
    }).parse(req.body);
    ctx.automod.assertClean({ title: ['Название', d.title], description: ['Описание', d.description] }, { actorId: req.user.id, where: 'category' });
    const minAbm = parseAbm(d.min_abm || '0') ?? 0;
    const slug = slugify(d.slug || d.title, 40);
    const flags = [req.body.staff_only === 'on' ? 1 : 0, req.body.is_hidden === 'on' ? 1 : 0];
    try {
      if (d.id) db.run('UPDATE categories SET title = ?, slug = ?, description = ?, icon = ?, color = ?, position = ?, min_abm = ?, staff_only = ?, is_hidden = ? WHERE id = ?', d.title, slug, d.description, d.icon, d.color, d.position, minAbm, ...flags, d.id);
      else db.run('INSERT INTO categories(title, slug, description, icon, color, position, min_abm, staff_only, is_hidden, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', d.title, slug, d.description, d.icon, d.color, d.position, minAbm, ...flags, now());
    } catch { throw new HttpError(409, 'Раздел с таким адресом уже есть'); }
    audit.log('admin.category_saved', { actorId: req.user.id, targetType: 'category', targetId: d.id ?? slug, ip: ip(req), meta: { title: d.title } });
    res.flash('ok', 'Раздел сохранён');
    res.redirect('/admin/categories');
  });
  r.post('/categories/:id/delete', adminOnly, (req, res) => {
    const id = intParam(req.params.id);
    if (db.get('SELECT COUNT(*) c FROM threads WHERE category_id = ?', id).c > 0) throw new HttpError(400, 'В разделе есть темы — сначала перенесите их или скройте раздел');
    db.run('DELETE FROM categories WHERE id = ?', id);
    audit.log('admin.category_deleted', { actorId: req.user.id, targetType: 'category', targetId: id, ip: ip(req) });
    res.redirect('/admin/categories');
  });

  // ---------- Настройки ----------
  // ---------- Документы и справочники (данные в базе, правка — только админ с 2FA, всё в истории) ----------
  r.get('/content', adminOnly, (req, res) => res.page('admin/content', {
    title: 'Документы и справочники', docs: ctx.content.legal().list, operator: ctx.content.get('legal.operator'), edition: ctx.content.get('legal.edition'),
    OPERATOR_FIELDS, DICTS, levelsText: ctx.content.levelsText(), xp: ctx.content.get('levels.xp_rules'),
    dictText: (k) => ctx.content.dictText(k), history: ctx.content.history(30),
  }));
  r.get('/content/doc/:slug', adminOnly, (req, res) => {
    const doc = ctx.content.rawDoc(String(req.params.slug));
    if (!doc) throw notFound('Документ не найден');
    res.page('admin/content-doc', { title: `Документ: ${doc.title}`, doc, body: ctx.content.docToText(doc), SEVERITIES });
  });
  const who = (req) => ({ actorId: req.user.id, ip: ip(req) });
  r.post('/content/doc/:slug', adminOnly, (req, res) => {
    const slug = String(req.params.slug);
    try { ctx.content.saveDoc(slug, req.body, who(req)); } catch (e) {
      if ((e.status ?? 500) >= 500) throw e;
      const doc = ctx.content.rawDoc(slug);
      if (!doc) throw e;
      return res.status(400).page('admin/content-doc', { title: `Документ: ${doc.title}`, doc: { ...doc, ...req.body }, body: String(req.body.body ?? ''), SEVERITIES, error: e.message });
    }
    res.flash('ok', 'Документ сохранён и уже опубликован');
    res.redirect(`/admin/content/doc/${slug}`);
  });
  r.post('/content/operator', adminOnly, (req, res) => { ctx.content.saveOperator(req.body, who(req)); res.flash('ok', 'Реквизиты сохранены'); res.redirect('/admin/content#operator'); });
  r.post('/content/levels', adminOnly, (req, res) => { ctx.content.saveLevels(req.body, who(req)); res.flash('ok', 'Уровни сохранены'); res.redirect('/admin/content#levels'); });
  r.post('/content/dict/:key', adminOnly, (req, res) => { ctx.content.saveDict(String(req.params.key), req.body.rows, who(req)); res.flash('ok', 'Справочник сохранён'); res.redirect('/admin/content#dicts'); });

  // ---------- ABM Reward ----------
  r.get('/rewards', adminOnly, (req, res) => res.page('admin/rewards', {
    title: 'ABM Reward', draws: ctx.weeklyReward.recent(12), eligible: ctx.weeklyReward.eligible(Date.now()).length, next: ctx.weeklyReward.nextDraw(),
  }));

  // ---------- Покупка ABM ----------
  r.get('/exchange', adminOnly, async (req, res) => {
    const status = Object.keys(ORDER_STATUS).includes(req.query.status) ? req.query.status : null;
    res.page('admin/exchange', {
      title: 'Покупка ABM', info: await ctx.exchange.info(), rates: await ctx.exchange.quoteRates(), rows: ctx.exchange.assetRows(),
      orders: ctx.exchange.list({ status }), status, stats: ctx.exchange.stats(), ASSETS, ASSET_KEYS, ORDER_STATUS, formatUsd, formatCoin,
    });
  });
  r.post('/exchange/config', adminOnly, (req, res) => {
    ctx.exchange.saveConfig(req.user, req.body);
    res.flash('ok', 'Настройки покупки сохранены');
    res.redirect('/admin/exchange');
  });
  r.post('/exchange/stock', adminOnly, (req, res) => {
    const v = parseAbm(req.body.stock);
    if (v == null) throw new HttpError(400, 'Неверный запас ABM');
    ctx.exchange.setStock(req.user, v);
    res.flash('ok', 'Запас ABM к продаже обновлён');
    res.redirect('/admin/exchange');
  });
  r.post('/exchange/orders/:id', adminOnly, async (req, res) => {
    const id = intParam(req.params.id);
    const note = String(req.body.note ?? '').trim().slice(0, 300);
    if (req.body.action === 'approve') { ctx.exchange.approve(req.user, id, note); res.flash('ok', `Заказ №${id} подтверждён, ABM зачислены`); }
    else if (req.body.action === 'reject') { ctx.exchange.reject(req.user, id, note); res.flash('ok', `Заказ №${id} отклонён`); }
    else if (req.body.action === 'recheck') {
      const o = ctx.exchange.order(id);
      if (!o?.txid) throw new HttpError(400, 'У заказа нет хеша транзакции');
      const { order } = await ctx.exchange.check(o);
      res.flash('ok', `Заказ №${id}: ${ORDER_STATUS[order.status]}`);
    }
    res.redirect(`/admin/exchange${req.body.back ? `?status=${encodeURIComponent(req.body.back)}` : ''}`);
  });

  r.get('/settings', adminOnly, (req, res) => res.page('admin/settings', { title: 'Настройки', defs: SETTING_DEFS, values: settings.all() }));
  r.post('/settings', adminOnly, (req, res) => {
    const changed = {};
    for (const [k, def] of Object.entries(SETTING_DEFS)) {
      if (def.hidden) continue;
      let v;
      if (def.type === 'bool') v = req.body[k] === 'on';
      else if (def.type === 'abm') { v = parseAbm(req.body[k]); if (v == null) throw new HttpError(400, `Неверное значение: ${def.label}`); }
      else if (def.type === 'int') { v = Number.parseInt(req.body[k], 10); if (!Number.isInteger(v) || v < 0) throw new HttpError(400, `Неверное значение: ${def.label}`); }
      else v = String(req.body[k] ?? '').slice(0, 300);
      if (v !== settings.get(k)) { changed[k] = v; settings.set(k, v); }
    }
    audit.log('admin.settings_changed', { actorId: req.user.id, ip: ip(req), meta: changed });
    res.flash('ok', 'Настройки сохранены');
    res.redirect('/admin/settings');
  });

  // ---------- Журналы ----------
  r.get('/audit', adminOnly, (req, res) => {
    const action = String(req.query.action ?? '').replace(/[^a-z_.]/g, '');
    const total = audit.list({ limit: 1, action }).total;
    const pg = paginate(total, req.query.page, 50);
    res.page('admin/audit', { title: 'Журнал аудита', rows: audit.list({ limit: 50, offset: pg.offset, action }).rows, pg, action });
  });
  r.get('/ledger', adminOnly, (req, res) => {
    const total = db.get('SELECT COUNT(*) c FROM ledger').c;
    const pg = paginate(total, req.query.page, 50);
    const rows = db.all('SELECT l.*, u.username FROM ledger l JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT ? OFFSET ?', pg.perPage, pg.offset);
    const byKind = db.all('SELECT kind, COUNT(*) c, SUM(delta) s FROM ledger GROUP BY kind ORDER BY s DESC');
    res.page('admin/ledger', { title: 'Реестр ABM', rows, pg, byKind, mismatches: ledger.reconcile() });
  });
  r.get('/mail', adminOnly, (req, res) => res.page('admin/mail', { title: 'Исходящая почта', mails: mailer.list(30), smtpOn: mailer.enabled, smtpHost: config.mail.smtp?.host ?? '' }));
  // Проверка SMTP и тестовое письмо на свою почту (DEV-24)
  r.post('/mail/test', adminOnly, async (req, res) => {
    const v = await mailer.verify();
    if (!v.ok) { res.flash('error', `SMTP не отвечает: ${v.error}`); return res.redirect('/admin/mail'); }
    const out = await mailer.send({ to: req.user.email, subject: 'Тестовое письмо — Abium Hub', text: `Здравствуйте, ${req.user.username}!\n\nЭто проверка почты сайта. Если вы читаете это письмо — отправка работает.\n\n— Abium Hub` });
    audit.log('admin.mail_test', { actorId: req.user.id, ip: ip(req), meta: { sent: out.sent } });
    res.flash(out.sent ? 'ok' : 'error', out.sent ? `Тестовое письмо отправлено на ${req.user.email}` : `Не отправлено: ${out.error}`);
    res.redirect('/admin/mail');
  });

  return r;
}
