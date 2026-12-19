import express, { Router } from 'express';
import { requireUser, safeNext } from '../middleware/auth.js';
import { notFound, clientIp, presenceOf } from '../lib/util.js';
import { wantsJson, intParam } from './helpers.js';

const msgJson = (m) => ({
  id: m.id, sender_id: m.sender_id, body: m.body, created_at: m.created_at, deleted: Boolean(m.deleted),
  reactions: m.reactions ?? [], forwarded_name: m.forwarded_name ?? null, edited: Boolean(m.edited), pinned: Boolean(m.pinned),
  image: m.image ?? null, reply: m.reply ?? null,
});

/** Друзья и личные сообщения (/me/friends, /me/messages). */
export function socialRoutes({ users, friends, userReports, limits }) {
  const r = Router();
  r.use(requireUser);

  const other = (req) => {
    const u = users.byName(String(req.params.username ?? '').replace(/^@/, ''));
    if (!u) throw notFound('Участник не найден');
    return u;
  };

  // ---------- Друзья ----------
  r.get('/friends', (req, res) => {
    const me = req.user.id;
    res.page('me/friends', {
      title: 'Друзья', bodyClass: 'page-social',
      list: friends.friends(me), incoming: friends.incoming(me), outgoing: friends.outgoing(me), blocked: friends.blockedList(me),
    });
  });

  const actions = {
    add: (me, o) => friends.request(me, o),
    accept: (me, o) => friends.accept(me, o),
    remove: (me, o) => friends.remove(me, o),
    block: (me, o) => friends.block(me, o),
    unblock: (me, o) => friends.unblock(me, o),
  };
  const okText = { outgoing: 'Заявка отправлена', friends: 'Теперь вы друзья — можно переписываться', none: 'Готово', blocked: 'Участник заблокирован', incoming: 'Готово' };

  /** Форма «добавить по логину» на странице друзей. */
  r.post('/friends', limits.write, (req, res, next) => {
    req.params.username = String(req.body.username ?? '').trim().replace(/^@/, '').slice(0, 40);
    req.params.action = 'add';
    req.body.next ??= '/me/friends';
    friendAction(req, res, next);
  });

  r.post('/friends/:username/:action', limits.write, (req, res, next) => friendAction(req, res, next));

  function friendAction(req, res, next) {
    if (!Object.hasOwn(actions, req.params.action)) return next(notFound());
    let o;
    try { o = other(req); } catch (err) {
      if (wantsJson(req)) return next(err);
      res.flash('error', err.message);
      return res.redirect(safeNext(req.body.next ?? '/me/friends'));
    }
    let status;
    try {
      status = actions[req.params.action](req.user, o);
    } catch (err) {
      if ((err.status ?? 500) >= 500 || wantsJson(req)) return next(err);
      res.flash('error', err.message);
      return res.redirect(safeNext(req.body.next ?? `/u/${o.username}`));
    }
    const text = req.params.action === 'unblock' ? 'Участник разблокирован' : okText[status] ?? 'Готово';
    if (wantsJson(req)) return res.json({ ok: true, status, text, counts: { requests: friends.incomingCount(req.user.id) } });
    res.flash('ok', text);
    res.redirect(safeNext(req.body.next ?? `/u/${o.username}`));
  }

  // ---------- Сообщения ----------
  // Страница переписки переехала в мессенджер (/messenger/@логин); здесь остался API личных диалогов.
  r.get('/messages/:username', (req, res) => {
    const o = other(req);
    const at = intParam(req.query.at);
    res.redirect(301, `/messenger/@${o.username}${at ? `?at=${at}` : ''}`);
  });

  /** Новые сообщения (опрос раз в несколько секунд) + статус дружбы и прочтения. */
  r.get('/messages/:username/poll', (req, res) => {
    const o = other(req);
    const me = req.user.id;
    const after = intParam(req.query.after);
    const before = intParam(req.query.before);
    const since = Number.parseInt(req.query.since, 10) || 0;
    const serverNow = Date.now();
    const afterNew = intParam(req.query.newer);
    const rows = before ? friends.conversation(me, o.id, { before, limit: 40 })
      : afterNew ? friends.conversation(me, o.id, { after: afterNew, limit: 60 })
      : friends.conversation(me, o.id, { after, limit: 100 });
    if (!before && rows.some((m) => m.recipient_id === me)) friends.markRead(me, o.id);
    const updates = since ? friends.updatesSince(me, o.id, since).filter((m) => !after || m.id <= after) : [];
    res.json({
      now: serverNow,
      messages: rows.map((m) => ({ ...msgJson(m), mine: m.sender_id === me })),
      updates: updates.map((m) => ({ ...msgJson(m), mine: m.sender_id === me })),
      status: friends.chatStatus(me, o.id),
      readUpTo: friends.readUpTo(me, o.id),
      online: Boolean(!o.hide_online && o.last_seen_at && Date.now() - o.last_seen_at < 180_000),
      presence: presenceOf(o, null)?.text ?? '',
      unread: friends.unreadMessages(me),
      typing: friends.isTyping(o.id, me),
      pinned: since ? friends.pinned(me, o.id).map((m) => ({ ...msgJson(m), mine: m.sender_id === me })) : undefined,
    });
  });

  r.post('/messages/:username/typing', (req, res) => {
    friends.setTyping(req.user, other(req));
    res.json({ ok: true });
  });
  r.get('/messages/:username/search', (req, res) => {
    const o = other(req);
    res.json({ results: friends.search(req.user.id, o.id, req.query.q) });
  });
  r.post('/messages/:username/edit', limits.write, (req, res) => {
    other(req);
    const m = friends.edit(req.user, intParam(req.body.id), req.body.body);
    res.json({ ok: true, message: { ...msgJson(m), mine: true } });
  });
  r.post('/messages/:username/pin', limits.write, (req, res) => {
    other(req);
    const m = friends.pin(req.user, intParam(req.body.id), req.body.on !== false);
    res.json({ ok: true, message: { ...msgJson(m), mine: m.sender_id === req.user.id } });
  });
  r.post('/messages/:username/prefs', limits.write, (req, res) => {
    const o = other(req);
    const patch = {};
    if (typeof req.body.pinned === 'boolean') patch.pinned = req.body.pinned;
    if (typeof req.body.muted === 'boolean') patch.muted = req.body.muted;
    res.json({ ok: true, prefs: friends.setChatPref(req.user.id, o.id, patch), unread: friends.unreadMessages(req.user.id) });
  });
  r.post('/messages/:username/photo', limits.write, express.raw({ type: ['image/*'], limit: '10mb' }), async (req, res) => {
    const o = other(req);
    const caption = (() => { try { return decodeURIComponent(String(req.get('X-Caption') ?? '')); } catch { return ''; } })();
    const m = await friends.sendPhoto(req.user, o, req.body, { caption, replyTo: intParam(req.get('X-Reply-To')) || null });
    res.json({ ok: true, message: { ...msgJson(m), mine: true } });
  });
  r.get('/dm-media/:file', (req, res) => {
    const file = friends.photoPath(req.user.id, String(req.params.file));
    if (!file) throw notFound();
    res.set({ 'Content-Type': 'image/webp', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'", 'Cache-Control': 'private, max-age=86400' });
    res.sendFile(file, (err) => { if (err && !res.headersSent) res.status(404).end(); });
  });

  // ---------- Действия с сообщениями ----------
  r.post('/messages/:username/react', limits.write, (req, res) => {
    other(req);
    const m = friends.react(req.user, intParam(req.body.id), String(req.body.emoji ?? 'hippo'));
    res.json({ ok: true, message: { ...msgJson(m), mine: m.sender_id === req.user.id } });
  });
  r.post('/messages/:username/delete', limits.write, (req, res) => {
    other(req);
    const scope = req.body.scope === 'all' ? 'all' : 'me';
    const ids = friends.deleteMessages(req.user, req.body.ids, scope);
    res.json({ ok: true, ids, scope });
  });
  r.post('/messages/:username', limits.write, (req, res) => {
    const o = other(req);
    try {
      const m = friends.send(req.user, o, req.body.body, { replyTo: intParam(req.body.reply_to) || null });
      if (wantsJson(req)) return res.json({ ok: true, message: { ...msgJson(m), mine: true } });
    } catch (err) {
      if ((err.status ?? 500) >= 500 || wantsJson(req)) throw err;
      res.flash('error', err.message);
    }
    res.redirect(`/messenger/@${o.username}`);
  });

  // ---------- Жалобы на участников ----------
  r.post('/report/:username', limits.write, (req, res, next) => {
    let o;
    try {
      o = other(req);
      const { id, merged } = userReports.create(req.user, o, { category: req.body.category, reason: req.body.reason, messageIds: req.body.messages }, { ip: clientIp(req) });
      if (wantsJson(req)) return res.json({ ok: true, id, merged });
      res.flash('ok', 'Жалоба отправлена — команда рассмотрит её');
    } catch (err) {
      if ((err.status ?? 500) >= 500 || wantsJson(req)) return next(err);
      res.flash('error', err.message);
    }
    res.redirect(o ? `/u/${o.username}` : '/');
  });
  r.post('/report/:id/image', limits.write, express.raw({ type: ['image/*'], limit: '8mb' }), async (req, res) => {
    await userReports.attachImage(req.user, intParam(req.params.id), req.body);
    res.json({ ok: true });
  });

  return r;
}
