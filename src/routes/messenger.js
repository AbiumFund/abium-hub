import express, { Router } from 'express';
import { requireUser } from '../middleware/auth.js';
import { notFound, presenceOf, plural, HttpError } from '../lib/util.js';
import { wantsJson, intParam } from './helpers.js';
import { MESSAGE_MAX, REACTIONS, EDIT_WINDOW } from '../services/friends.js';
import { REPORT_CATEGORIES } from '../services/userReports.js';
import { isEn, translate, translateHtml } from '../lib/i18n.js';

/** Сообщение в JSON для браузера (личное или из беседы). */
/** Системные сообщения бесед хранятся по-русски и переводятся при показе; текст участников не трогаем. */
const sysText = (m) => {
  if (m.kind !== 'system' || !isEn()) return m.body;
  const kept = [];
  // названия бесед в «…» — текст участников, его не переводим
  const out = translate(String(m.body).replace(/«([^»]*)»/g, (_, x) => `«qz${kept.push(x) - 1}qz»`));
  return out.replace(/qz(\d+)qz/g, (_, i) => kept[Number(i)] ?? '');
};
export const msgJson = (m, meId) => ({
  id: m.id, sender_id: m.sender_id, body: sysText(m), created_at: m.created_at, deleted: Boolean(m.deleted),
  reactions: m.reactions ?? [], forwarded_name: m.forwarded_name ?? null, edited: Boolean(m.edited), pinned: Boolean(m.pinned),
  image: m.image ?? null, reply: m.reply ?? null, kind: m.kind ?? 'text', sender: m.sender ?? null,
  mine: m.mine ?? (m.sender_id === meId),
});

const ONLINE_MS = 180_000;
const isOnline = (u) => Boolean(u && !u.hide_online && u.last_seen_at && Date.now() - u.last_seen_at < ONLINE_MS);
const WRITABLE = new Set(['friends', 'open']);

/**
 * Мессенджер: /messenger — список чатов и переписка на весь экран.
 * Личные диалоги — /messenger/@логин (данные в direct_messages), беседы — /messenger/g/:id (chat_messages).
 * API бесед — /me/chats/:id/* в том же формате, что и /me/messages/:логин/*.
 */
export function messengerRoutes({ users, friends, chats, limits }) {
  const r = Router();
  const auth = [requireUser];

  const userByName = (name) => {
    const u = users.byName(String(name ?? '').trim().replace(/^@/, '').slice(0, 40));
    if (!u) throw notFound('Участник не найден');
    return u;
  };
  const chatId = (req) => {
    const id = intParam(req.params.id);
    if (!id) throw notFound('Беседа не найдена');
    return id;
  };

  /** Непрочитанные для значка в шапке: личные + беседы + приглашения. */
  const unreadAll = (uid) => friends.unreadMessages(uid) + chats.unreadTotal(uid) + friends.incomingInviteCount(uid) + chats.invitationCount(uid);

  /** Список чатов слева: личные и беседы вперемешку по времени, закреплённые сверху. */
  function sidebar(me) {
    const dms = friends.conversations(me.id).map((c) => ({
      key: `u:${c.username.toLowerCase()}`, kind: 'dm', href: `/messenger/@${c.username}`, title: c.display_name || c.username, sub: `@${c.username}`,
      user: c, online: c.online, last_body: c.last_body, prefix: c.last_sender === me.id ? 'Вы: ' : '', last_at: c.last_at,
      unread: c.unread, muted: Boolean(c.muted), pinned_at: c.chat_pinned ?? null, locked: !WRITABLE.has(c.cstatus),
    }));
    const groups = chats.list(me.id).map((g) => ({
      key: `g:${g.id}`, kind: 'group', href: `/messenger/g/${g.id}`, title: g.title, sub: `${g.members} ${plural(g.members, ['участник', 'участника', 'участников'])}`,
      chat: g, last_body: g.last_kind === 'system' ? sysText({ kind: 'system', body: g.last_body }) : g.last_body || 'Сообщений пока нет',
      prefix: g.last_kind === 'system' || !g.last_sender ? '' : g.last_sender === me.id ? 'Вы: ' : `${g.last_name || g.last_username}: `,
      last_at: g.last_at ?? g.created_at, unread: g.unread, muted: Boolean(g.muted), pinned_at: g.chat_pinned ?? null, system: g.last_kind === 'system',
    }));
    const items = [...dms, ...groups].sort((a, b) => (Boolean(b.pinned_at) - Boolean(a.pinned_at)) || ((b.pinned_at ?? 0) - (a.pinned_at ?? 0)) || ((b.last_at ?? 0) - (a.last_at ?? 0)));
    const inConv = new Set(dms.map((d) => d.user.id));
    return {
      items,
      dmInvites: friends.incomingInvites(me.id),
      chatInvites: chats.invitations(me.id),
      friendsFree: friends.friends(me.id).filter((f) => !inConv.has(f.id)),
    };
  }

  /** Получатели для «Переслать» и «Новая беседа»: друзья, собеседники с открытым диалогом и мои беседы. */
  function targets(me) {
    const seen = new Set();
    const people = [];
    for (const f of friends.friends(me.id)) { seen.add(f.id); people.push({ ...f, key: `u:${f.username.toLowerCase()}`, isFriend: true }); }
    for (const c of friends.conversations(me.id)) if (!seen.has(c.id) && WRITABLE.has(c.cstatus)) { seen.add(c.id); people.push({ ...c, key: `u:${c.username.toLowerCase()}`, isFriend: false }); }
    return { people, groups: chats.list(me.id) };
  }

  function page(req, res, extra) {
    const me = req.user;
    res.locals.unreadMessages = unreadAll(me.id);
    res.page('messenger', {
      title: extra.title ?? 'Мессенджер', bodyClass: 'page-messenger', noFooter: true,
      side: sidebar(me), activeKey: extra.activeKey ?? null, view: extra.view ?? 'empty',
      targets: targets(me), max: MESSAGE_MAX, reactions: REACTIONS, reportCategories: REPORT_CATEGORIES,
      ...extra,
    });
  }

  // ---------- Старые адреса ----------
  r.get('/me/messages', ...auth, (req, res) => res.redirect(301, '/messenger'));

  // ---------- Страницы ----------
  r.get('/messenger', ...auth, (req, res) => page(req, res, { view: 'empty' }));

  r.get('/messenger/@:username', ...auth, (req, res) => {
    const me = req.user;
    const o = userByName(req.params.username);
    if (o.id === me.id) return res.redirect('/messenger');
    const at = intParam(req.query.at);
    const firstUnread = friends.firstUnread(me.id, o.id);
    const messages = friends.conversation(me.id, o.id, at ? { around: at } : firstUnread ? { around: firstUnread - 1 } : {});
    friends.markRead(me.id, o.id);
    const cstatus = friends.chatStatus(me.id, o.id);
    const peer = { ...o, online: isOnline(o) };
    page(req, res, {
      title: `Чат с @${o.username}`, view: 'dm', activeKey: `u:${o.username.toLowerCase()}`,
      peer, cstatus, fstatus: friends.status(me.id, o.id),
      inviteNote: cstatus === 'invite_received' ? friends.inviteNote(o.id, me.id) : '',
      presence: peer.online ? 'в сети' : (presenceOf({ ...o, id: -1 }, null)?.text ?? ''),
      chatPref: friends.chatPref(me.id, o.id),
      chatData: {
        kind: 'dm', key: `u:${o.username.toLowerCase()}`,
        messages: messages.map((m) => msgJson(m, me.id)),
        readUpTo: friends.readUpTo(me.id, o.id), firstUnread, jumpTo: at, hasMore: messages.length >= 40,
        pinned: friends.pinned(me.id, o.id).map((m) => msgJson(m, me.id)),
        reactions: REACTIONS, editWindow: EDIT_WINDOW, prefs: friends.chatPref(me.id, o.id), canPin: true, canModerate: false,
      },
    });
  });

  r.get('/messenger/g/:id', ...auth, (req, res) => {
    const me = req.user;
    const id = chatId(req);
    const d = chats.details(me, id);
    if (d.me.status === 'invited') {
      return page(req, res, { title: d.chat.title, view: 'chat-invite', activeKey: `g:${id}`, info: d, inviter: d.members.find((x) => x.id === d.me.invited_by) ?? null });
    }
    const at = intParam(req.query.at);
    const firstUnread = chats.firstUnread(me, id);
    const messages = chats.conversation(me, id, at ? { around: at } : firstUnread ? { around: firstUnread - 1 } : {});
    chats.markRead(me, id);
    page(req, res, {
      title: d.chat.title, view: 'group', activeKey: `g:${id}`, info: d,
      chatPref: chats.pref(me.id, id),
      chatData: {
        kind: 'group', key: `g:${id}`, title: d.chat.title,
        messages: messages.map((m) => msgJson(m, me.id)),
        readUpTo: chats.readUpTo(me.id, id), firstUnread, jumpTo: at, hasMore: messages.length >= 40,
        pinned: chats.pinned(me.id, id).map((m) => msgJson(m, me.id)),
        reactions: REACTIONS, editWindow: EDIT_WINDOW, prefs: chats.pref(me.id, id), canPin: d.canManage, canModerate: d.canManage,
      },
    });
  });

  /** Ссылка-приглашение в беседу: предпросмотр и кнопка «Вступить». */
  r.get('/messenger/join/:token', ...auth, (req, res) => {
    const chat = chats.byToken(req.params.token);
    if (!chat) throw notFound('Ссылка-приглашение недействительна или отключена');
    try { chats.access(req.user, chat.id); return res.redirect(`/messenger/g/${chat.id}`); } catch { /* ещё не участник */ }
    page(req, res, { title: chat.title, view: 'join', joinChat: { ...chat, count: chats.memberCount(chat.id) }, token: req.params.token });
  });
  r.post('/messenger/join/:token', ...auth, limits.write, (req, res) => {
    const chat = chats.joinByToken(req.user, req.params.token);
    if (wantsJson(req)) return res.json({ ok: true, id: chat.id });
    res.redirect(`/messenger/g/${chat.id}`);
  });

  // ---------- Живое обновление списка ----------
  r.get('/messenger/list', ...auth, (req, res, next) => {
    const me = req.user;
    res.render('partials/messenger-list', { ...res.locals, side: sidebar(me), activeKey: String(req.query.active ?? '') }, (err, html) => {
      if (err) return next(err);
      res.json({ html: isEn() ? translateHtml(html) : html, unread: unreadAll(me.id) });
    });
  });

  /** Поиск участников по логину (для «Новый чат» и «Добавить в беседу»). */
  r.get('/messenger/users', ...auth, (req, res) => {
    const q = String(req.query.q ?? '').trim().replace(/^@/, '').slice(0, 40);
    if (q.length < 2) return res.json({ users: [] });
    const me = req.user.id;
    const list = users.searchByName ? users.searchByName(q, 12) : [];
    res.json({
      users: list.filter((u) => u.id !== me && !u.is_system && u.status !== 'banned').slice(0, 10).map((u) => ({
        username: u.username, name: u.display_name || u.username, status: friends.chatStatus(me, u.id), friend: friends.areFriends(me, u.id),
        avatar: res.locals.v.avatar(u, 36),
      })),
    });
  });

  // ---------- Приглашение к личному диалогу ----------
  r.post('/messenger/dm-invite/:username', ...auth, limits.write, (req, res) => {
    const o = userByName(req.params.username);
    const status = friends.invite(req.user, o, req.body.note);
    if (wantsJson(req)) return res.json({ ok: true, status });
    res.flash('ok', status === 'invite_sent' ? 'Приглашение отправлено' : 'Диалог открыт');
    res.redirect(`/messenger/@${o.username}`);
  });
  r.post('/messenger/dm-invite/:username/:action', ...auth, limits.write, (req, res, next) => {
    const o = userByName(req.params.username);
    let status;
    if (req.params.action === 'accept') status = friends.acceptInvite(req.user, o);
    else if (req.params.action === 'drop') status = friends.dropInvite(req.user, o);
    else return next(notFound());
    if (wantsJson(req)) return res.json({ ok: true, status });
    res.redirect(`/messenger/@${o.username}`);
  });

  // ---------- Беседы: создание и управление ----------
  const usersFrom = (list) => (Array.isArray(list) ? list : String(list ?? '').split(/[\s,]+/)).map((x) => String(x).trim().replace(/^@/, '')).filter(Boolean).slice(0, 50)
    .map((name) => users.byName(name)).filter(Boolean);

  r.post('/messenger/chats', ...auth, limits.write, (req, res) => {
    const out = chats.create(req.user, { title: req.body.title, about: req.body.about, members: usersFrom(req.body.members) });
    if (wantsJson(req)) return res.json({ ok: true, ...out, href: `/messenger/g/${out.id}` });
    res.redirect(`/messenger/g/${out.id}`);
  });

  const json = (fn) => (req, res) => res.json({ ok: true, ...(fn(req, res) ?? {}) });
  r.get('/me/chats/:id/info', ...auth, (req, res) => {
    const d = chats.details(req.user, chatId(req));
    const v = res.locals.v;
    const pack = (u) => ({ username: u.username, name: u.display_name || u.username, role: u.role, online: u.online, avatar: v.avatar(u, 36), me: u.id === req.user.id });
    res.json({
      chat: { id: d.chat.id, title: d.chat.title, about: d.chat.about, link: d.canManage && d.chat.invite_token ? `/messenger/join/${d.chat.invite_token}` : null },
      role: d.me.role, canManage: d.canManage, isOwner: d.isOwner,
      members: d.members.map(pack), invited: d.invited.map(pack), online: d.onlineCount,
    });
  });
  r.post('/me/chats/:id/update', ...auth, limits.write, json((req) => { const c = chats.update(req.user, chatId(req), { title: req.body.title, about: req.body.about }); return { title: c.title, about: c.about }; }));
  r.post('/me/chats/:id/members', ...auth, limits.write, json((req) => ({ results: chats.addMembers(req.user, chatId(req), usersFrom(req.body.usernames)) })));
  r.post('/me/chats/:id/members/:username/remove', ...auth, limits.write, json((req) => ({ result: chats.removeMember(req.user, chatId(req), userByName(req.params.username)) })));
  r.post('/me/chats/:id/members/:username/role', ...auth, limits.write, json((req) => ({ role: chats.setRole(req.user, chatId(req), userByName(req.params.username), String(req.body.role ?? '')) })));
  r.post('/me/chats/:id/leave', ...auth, limits.write, (req, res) => {
    chats.leave(req.user, chatId(req));
    if (wantsJson(req)) return res.json({ ok: true, href: '/messenger' });
    res.redirect('/messenger');
  });
  r.post('/me/chats/:id/link', ...auth, limits.write, json((req) => ({ link: `/messenger/join/${chats.inviteLink(req.user, chatId(req), { reset: req.body.reset === true })}` })));
  r.post('/me/chats/:id/link/revoke', ...auth, limits.write, json((req) => { chats.revokeLink(req.user, chatId(req)); }));
  r.post('/me/chats/:id/accept', ...auth, limits.write, (req, res) => {
    const c = chats.acceptInvite(req.user, chatId(req));
    if (wantsJson(req)) return res.json({ ok: true, href: `/messenger/g/${c.id}` });
    res.redirect(`/messenger/g/${c.id}`);
  });
  r.post('/me/chats/:id/decline', ...auth, limits.write, (req, res) => {
    chats.declineInvite(req.user, chatId(req));
    if (wantsJson(req)) return res.json({ ok: true, href: '/messenger' });
    res.redirect('/messenger');
  });

  // ---------- Беседы: сообщения (тот же формат, что у личных) ----------
  r.get('/me/chats/:id/poll', ...auth, (req, res) => {
    const me = req.user;
    const id = chatId(req);
    const before = intParam(req.query.before);
    const after = intParam(req.query.after);
    const since = Number.parseInt(req.query.since, 10) || 0;
    const serverNow = Date.now();
    const rows = before ? chats.conversation(me, id, { before, limit: 40 }) : chats.conversation(me, id, { after, limit: 100 });
    if (!before && rows.length) chats.markRead(me, id);
    const updates = since ? chats.updatesSince(me, id, since).filter((m) => !after || m.id <= after) : [];
    const typingNames = chats.typingNames(me.id, id);
    const d = chats.details(me, id);
    res.json({
      now: serverNow,
      messages: rows.map((m) => msgJson(m, me.id)),
      updates: updates.map((m) => msgJson(m, me.id)),
      status: 'member', readUpTo: chats.readUpTo(me.id, id), online: d.onlineCount > 0,
      presence: `${d.members.length} ${plural(d.members.length, ['участник', 'участника', 'участников'])}${d.onlineCount ? (isEn() ? `, ${d.onlineCount} online` : `, ${d.onlineCount} в сети`) : ''}`,
      typing: typingNames.length > 0, typingWho: typingNames.join(', '), typingMany: typingNames.length > 1,
      title: d.chat.title, canManage: d.canManage,
      unread: unreadAll(me.id),
      pinned: since ? chats.pinned(me.id, id).map((m) => msgJson(m, me.id)) : undefined,
    });
  });
  r.post('/me/chats/:id/typing', ...auth, json((req) => { chats.setTyping(req.user, chatId(req)); }));
  r.get('/me/chats/:id/search', ...auth, (req, res) => res.json({ results: chats.search(req.user, chatId(req), req.query.q) }));
  r.post('/me/chats/:id/edit', ...auth, limits.write, json((req) => ({ message: msgJson(chats.edit(req.user, chatId(req), intParam(req.body.id), req.body.body), req.user.id) })));
  r.post('/me/chats/:id/pin', ...auth, limits.write, json((req) => ({ message: msgJson(chats.pin(req.user, chatId(req), intParam(req.body.id), req.body.on !== false), req.user.id) })));
  r.post('/me/chats/:id/prefs', ...auth, limits.write, json((req) => {
    const patch = {};
    if (typeof req.body.pinned === 'boolean') patch.pinned = req.body.pinned;
    if (typeof req.body.muted === 'boolean') patch.muted = req.body.muted;
    return { prefs: chats.setPref(req.user, chatId(req), patch), unread: unreadAll(req.user.id) };
  }));
  r.post('/me/chats/:id/photo', ...auth, limits.write, express.raw({ type: ['image/*'], limit: '10mb' }), async (req, res) => {
    const caption = (() => { try { return decodeURIComponent(String(req.get('X-Caption') ?? '')); } catch { return ''; } })();
    const m = await chats.sendPhoto(req.user, chatId(req), req.body, { caption, replyTo: intParam(req.get('X-Reply-To')) || null });
    res.json({ ok: true, message: msgJson(m, req.user.id) });
  });
  r.get('/me/chat-media/:file', ...auth, (req, res) => {
    const file = chats.photoPath(req.user.id, String(req.params.file));
    if (!file) throw notFound();
    res.set({ 'Content-Type': 'image/webp', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'", 'Cache-Control': 'private, max-age=86400' });
    res.sendFile(file, (err) => { if (err && !res.headersSent) res.status(404).end(); });
  });
  r.post('/me/chats/:id/react', ...auth, limits.write, json((req) => ({ message: msgJson(chats.react(req.user, chatId(req), intParam(req.body.id), String(req.body.emoji ?? 'hippo')), req.user.id) })));
  r.post('/me/chats/:id/delete', ...auth, limits.write, json((req) => {
    const scope = req.body.scope === 'all' ? 'all' : 'me';
    return { ids: chats.deleteMessages(req.user, chatId(req), req.body.ids, scope), scope };
  }));
  r.post('/me/chats/:id', ...auth, limits.write, json((req) => ({ message: msgJson(chats.send(req.user, chatId(req), req.body.body, { replyTo: intParam(req.body.reply_to) || null }), req.user.id) })));

  // ---------- Пересылка между любыми чатами ----------
  /** from / to: 'u:логин' — личный диалог, 'g:id' — беседа. */
  r.post('/me/forward', ...auth, limits.write, (req, res) => {
    const me = req.user;
    const ids = [...new Set((Array.isArray(req.body.ids) ? req.body.ids : []).map((x) => Number.parseInt(x, 10)).filter((x) => x > 0))].slice(0, 20);
    if (!ids.length) throw new HttpError(400, 'Не выбраны сообщения');
    const from = String(req.body.from ?? '');
    const to = String(req.body.to ?? '');
    const items = from.startsWith('g:') ? chats.forwardSource(me, intParam(from.slice(2)), ids) : friends.forwardSource(me, ids);
    let key;
    let label;
    if (to.startsWith('g:')) {
      const gid = intParam(to.slice(2));
      chats.insertForwarded(me, gid, items);
      key = `g:${gid}`; label = `«${chats.get(gid)?.title ?? 'беседа'}»`;
    } else {
      const o = userByName(to.replace(/^u:/, ''));
      friends.insertForwarded(me, o, items);
      key = `u:${o.username.toLowerCase()}`; label = `@${o.username}`;
    }
    res.json({ ok: true, key, label, to: label });
  });

  /** Счётчики для шапки. */
  r.get('/me/social/counters', ...auth, (req, res) => {
    res.json({ messages: unreadAll(req.user.id), requests: friends.incomingCount(req.user.id) });
  });

  return r;
}
