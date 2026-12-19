import { emojiPlain } from '../lib/emoji.js';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { now } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { randomToken } from '../lib/crypto.js';

const USER_COLS = 'u.id, u.username, u.display_name, u.avatar_hue, u.avatar_file, u.is_official, u.dev_rank, u.role, u.is_system, u.last_seen_at, u.hide_online';
export const MESSAGE_MAX = 2000;
const ONLINE_MS = 3 * 60_000;

/**
 * Друзья и личные сообщения.
 * Написать можно только другу: заявка должна быть принята второй стороной.
 */
/** Реакции как в мессенджере: бегемотик + классические эмодзи. Одна реакция от участника на сообщение. */
export const REACTIONS = ['hippo', '👍', '❤️', '😂', '😮', '😢', '🔥', '👎'];
export const EDIT_WINDOW = 48 * 3600_000;
export const DM_FILE_RE = /^dm-\d+-[\w-]+\.webp$/;
const IMG_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif']);
const TYPING_MS = 5000;

export const SPAM_BURST = 5;
export const SPAM_WINDOW = 2000;

export function createFriends({ db, config, notifications, audit }) {
  const mediaDir = path.join(config?.dataDir ?? 'data', 'dm-media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const typing = new Map(); // `${from}:${to}` -> время последнего «печатает»
  const pair = (a, b) => (a < b ? [a, b] : [b, a]);
  const row = (a, b) => db.get('SELECT * FROM friendships WHERE user_lo = ? AND user_hi = ?', ...pair(a, b));
  const withOnline = (u) => (u ? { ...u, online: Boolean(!u.hide_online && u.last_seen_at && Date.now() - u.last_seen_at < ONLINE_MS) } : u);

  const iBlocked = (meId, otherId) => Boolean(db.get('SELECT 1 FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?', meId, otherId));

  /** Состояние связи с точки зрения `me`: none | outgoing | incoming | friends | blocked (я заблокировал) | blocked_by (меня заблокировали) | self. */
  function status(meId, otherId) {
    if (meId === otherId) return 'self';
    if (iBlocked(meId, otherId)) return 'blocked';
    if (iBlocked(otherId, meId)) return 'blocked_by';
    const f = row(meId, otherId);
    if (!f) return 'none';
    if (f.status === 'accepted') return 'friends';
    return f.requester_id === meId ? 'outgoing' : 'incoming';
  }

  function target(me, other) {
    if (!other) throw new HttpError(404, 'Участник не найден');
    if (other.id === me.id) throw new HttpError(400, 'Нельзя добавить в друзья самого себя');
    if (other.is_system) throw new HttpError(400, 'Служебный аккаунт не принимает заявки');
    if (other.status === 'banned') throw new HttpError(400, 'Участник заблокирован');
    if (iBlocked(me.id, other.id)) throw new HttpError(403, `Вы заблокировали @${other.username}. Сначала разблокируйте.`);
    if (iBlocked(other.id, me.id)) throw new HttpError(403, 'Этот участник ограничил заявки и сообщения');
    return other;
  }

  // Антиспам: не больше SPAM_BURST сообщений за SPAM_WINDOW мс от одного участника (пересылка пачкой — одно действие).
  const sendLog = new Map();
  function antiSpam(userId) {
    const t = now();
    const log = (sendLog.get(userId) ?? []).filter((x) => t - x < SPAM_WINDOW);
    if (log.length >= SPAM_BURST) {
      const wait = Math.max(1, Math.ceil((SPAM_WINDOW - (t - log[0])) / 1000));
      sendLog.set(userId, log);
      throw new HttpError(429, `Не так быстро: не больше ${SPAM_BURST} сообщений за ${SPAM_WINDOW / 1000} секунды. Подождите ${wait} с.`);
    }
    log.push(t);
    sendLog.set(userId, log);
    if (sendLog.size > 5000) for (const [k, v] of sendLog) if (t - v.at(-1) > SPAM_WINDOW) sendLog.delete(k);
  }

  const invite = (fromId, toId) => db.get('SELECT * FROM dm_invites WHERE from_id = ? AND to_id = ?', fromId, toId);
  /** Принятое приглашение к диалогу в любую сторону — переписка открыта и без дружбы. */
  const inviteOpen = (a, b) => Boolean(db.get("SELECT 1 FROM dm_invites WHERE ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)) AND status = 'accepted'", a, b, b, a));

  /**
   * Состояние переписки: friends | open (приглашение принято) | invite_sent | invite_received
   * | none | outgoing | incoming (заявки в друзья) | blocked | blocked_by | self.
   */
  function chatStatus(meId, otherId) {
    const st = status(meId, otherId);
    if (st === 'friends' || st === 'blocked' || st === 'blocked_by' || st === 'self') return st;
    if (inviteOpen(meId, otherId)) return 'open';
    if (invite(otherId, meId)?.status === 'pending') return 'invite_received';
    if (invite(meId, otherId)?.status === 'pending') return 'invite_sent';
    return st;
  }
  const canChat = (meId, otherId) => ['friends', 'open'].includes(chatStatus(meId, otherId));

  /** Можно ли `me` писать `other`: друзьям или по принятому приглашению, без блокировок в любую сторону. */
  function assertCanWrite(me, other) {
    if (iBlocked(me.id, other.id)) throw new HttpError(403, `Вы заблокировали @${other.username}. Разблокируйте, чтобы писать.`);
    if (iBlocked(other.id, me.id)) throw new HttpError(403, 'Этот участник ограничил сообщения — написать ему нельзя');
    if (!canChat(me.id, other.id)) throw new HttpError(403, `Писать можно друзьям или тем, кто принял приглашение к диалогу. Пригласите @${other.username} или добавьте в друзья.`);
  }
  /** Сообщение из переписки, где участвует `meId`, иначе 404. */
  function ownConvMessage(meId, id) {
    const m = db.get('SELECT * FROM direct_messages WHERE id = ? AND (sender_id = ? OR recipient_id = ?)', Number(id), meId, meId);
    if (!m) throw new HttpError(404, 'Сообщение не найдено');
    return m;
  }
  /** Реакции, ответ, автор пересланного, пометки «удалено»/«изменено» — в удобном для шаблона и JSON виде. */
  function decorate(rows, meId) {
    const names = new Map();
    const nameOf = (id) => {
      if (!names.has(id)) names.set(id, db.get('SELECT username FROM users WHERE id = ?', id)?.username ?? 'удалённый участник');
      return names.get(id);
    };
    return rows.map((m) => {
      const rs = db.all('SELECT user_id, emoji FROM dm_reactions WHERE message_id = ? ORDER BY created_at', m.id);
      const groups = [];
      for (const r of rs) {
        let g = groups.find((x) => x.emoji === r.emoji);
        if (!g) groups.push(g = { emoji: r.emoji, count: 0, mine: false });
        g.count++;
        if (r.user_id === meId) g.mine = true;
      }
      let reply = null;
      if (m.reply_to) {
        const o = db.get('SELECT id, sender_id, body, deleted_at, image_file FROM direct_messages WHERE id = ?', m.reply_to);
        reply = o ? { id: o.id, mine: o.sender_id === meId, name: nameOf(o.sender_id), body: o.deleted_at ? 'Сообщение удалено' : (o.body || (o.image_file ? 'Фото' : '')).slice(0, 140), photo: Boolean(o.image_file && !o.deleted_at), deleted: Boolean(o.deleted_at) } : null;
      }
      const del = Boolean(m.deleted_at);
      return {
        ...m,
        body: del ? '' : m.body,
        deleted: del,
        reactions: del ? [] : groups,
        forwarded_name: m.forwarded_from && !del ? nameOf(m.forwarded_from) : null,
        edited: Boolean(m.edited_at) && !del,
        pinned: Boolean(m.pinned_at) && !del,
        image: m.image_file && !del ? { url: `/me/dm-media/${m.image_file}`, w: m.image_w, h: m.image_h } : null,
        reply: del ? null : reply,
      };
    });
  }
  const touch = (id) => db.run('UPDATE direct_messages SET updated_at = ? WHERE id = ?', now(), id);
  const convWhere = `((m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?))`;
  const normBody = (text) => String(text ?? '').replace(/\r\n?/g, '\n').trim();
  function replyTarget(meId, otherId, id) {
    if (!id) return null;
    const o = db.get(`SELECT id FROM direct_messages m WHERE id = ? AND ${convWhere} AND deleted_at IS NULL`, Number(id), meId, otherId, otherId, meId);
    if (!o) throw new HttpError(400, 'Сообщение для ответа не найдено');
    return o.id;
  }

  const api = {
    status,
    antiSpam,
    chatStatus,
    canChat,
    areFriends: (a, b) => status(a, b) === 'friends',

    // ---------- Приглашение к диалогу (без дружбы) ----------
    /** Пригласить к переписке. Если встречное приглашение уже есть — диалог открывается сразу. */
    invite(me, other, note = '') {
      target(me, other);
      const text = normBody(note).slice(0, 300);
      return db.tx(() => {
        const st = chatStatus(me.id, other.id);
        if (st === 'friends' || st === 'open') return st;
        if (st === 'invite_received') return api.acceptInvite(me, other);
        if (st === 'invite_sent') { db.run('UPDATE dm_invites SET note = ? WHERE from_id = ? AND to_id = ?', text, me.id, other.id); return st; }
        const pending = db.get("SELECT COUNT(*) c FROM dm_invites WHERE from_id = ? AND status = 'pending'", me.id).c;
        if (pending >= 50) throw new HttpError(429, 'Слишком много неотвеченных приглашений. Подождите ответов.');
        db.run('INSERT OR REPLACE INTO dm_invites(from_id, to_id, status, note, created_at) VALUES (?, ?, ?, ?, ?)', me.id, other.id, 'pending', text, now());
        notifications.push(other.id, { kind: 'friend', actorId: me.id, text: `@${me.username} приглашает вас к диалогу${text ? `: «${text.slice(0, 80)}»` : ''}`, link: `/messenger/@${me.username}` });
        return 'invite_sent';
      });
    },
    acceptInvite(me, other) {
      target(me, other);
      const inv = invite(other.id, me.id);
      if (!inv) throw new HttpError(404, 'Приглашение не найдено');
      if (inv.status !== 'accepted') {
        db.run("UPDATE dm_invites SET status = 'accepted', accepted_at = ? WHERE from_id = ? AND to_id = ?", now(), other.id, me.id);
        notifications.push(other.id, { kind: 'friend', actorId: me.id, text: `@${me.username} принял(а) приглашение — можно переписываться`, link: `/messenger/@${me.username}` });
      }
      return chatStatus(me.id, other.id);
    },
    /** Отклонить входящее или отозвать своё приглашение (принятое тоже — диалог закроется, если вы не друзья). */
    dropInvite(me, other) {
      if (!other) throw new HttpError(404, 'Участник не найден');
      db.run('DELETE FROM dm_invites WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)', me.id, other.id, other.id, me.id);
      return chatStatus(me.id, other.id);
    },
    inviteNote: (fromId, toId) => invite(fromId, toId)?.note ?? '',
    incomingInvites(userId) {
      return db.all(`SELECT ${USER_COLS}, i.note, i.created_at invited_at FROM dm_invites i JOIN users u ON u.id = i.from_id
        WHERE i.to_id = ? AND i.status = 'pending'
          AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE b.blocker_id = ? AND b.blocked_id = i.from_id)
        ORDER BY i.created_at DESC LIMIT 50`, userId, userId).map(withOnline);
    },
    incomingInviteCount: (userId) => db.get("SELECT COUNT(*) c FROM dm_invites i WHERE i.to_id = ? AND i.status = 'pending' AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE b.blocker_id = ? AND b.blocked_id = i.from_id)", userId, userId).c,

    /** Отправить заявку. Если встречная заявка уже есть — дружба принимается сразу. */
    request(me, other) {
      target(me, other);
      return db.tx(() => {
        const f = row(me.id, other.id);
        if (f?.status === 'accepted') return 'friends';
        if (f && f.requester_id === me.id) return 'outgoing';
        if (f) return api.accept(me, other);
        const pending = db.get("SELECT COUNT(*) c FROM friendships WHERE requester_id = ? AND status = 'pending'", me.id).c;
        if (pending >= 200) throw new HttpError(429, 'Слишком много неотвеченных заявок. Подождите ответов.');
        const [lo, hi] = pair(me.id, other.id);
        db.run('INSERT INTO friendships(user_lo, user_hi, requester_id, status, created_at) VALUES (?, ?, ?, ?, ?)', lo, hi, me.id, 'pending', now());
        notifications.push(other.id, { kind: 'friend', actorId: me.id, text: `@${me.username} хочет добавить вас в друзья`, link: '/me/friends' });
        return 'outgoing';
      });
    },

    accept(me, other) {
      target(me, other);
      return db.tx(() => {
        const f = row(me.id, other.id);
        if (!f) throw new HttpError(404, 'Заявка не найдена');
        if (f.status === 'accepted') return 'friends';
        if (f.requester_id === me.id) throw new HttpError(400, 'Дождитесь, пока @' + other.username + ' примет заявку');
        db.run("UPDATE friendships SET status = 'accepted', accepted_at = ? WHERE id = ?", now(), f.id);
        notifications.push(other.id, { kind: 'friend', actorId: me.id, text: `@${me.username} принял(а) вашу заявку — теперь можно переписываться`, link: `/messenger/@${me.username}` });
        audit?.log('friend.accept', { actorId: me.id, targetType: 'user', targetId: other.id });
        return 'friends';
      });
    },

    /** Отклонить входящую, отозвать исходящую или удалить из друзей — во всех случаях связь исчезает. */
    remove(me, other) {
      if (!other) throw new HttpError(404, 'Участник не найден');
      const [lo, hi] = pair(me.id, other.id);
      db.run('DELETE FROM friendships WHERE user_lo = ? AND user_hi = ?', lo, hi);
      return 'none';
    },

    friends(userId) {
      return db.all(`SELECT ${USER_COLS}, f.accepted_at FROM friendships f
        JOIN users u ON u.id = CASE WHEN f.user_lo = ? THEN f.user_hi ELSE f.user_lo END
        WHERE (f.user_lo = ? OR f.user_hi = ?) AND f.status = 'accepted' ORDER BY u.last_seen_at DESC`, userId, userId, userId).map(withOnline);
    },
    incoming(userId) {
      return db.all(`SELECT ${USER_COLS}, f.created_at requested_at FROM friendships f JOIN users u ON u.id = f.requester_id
        WHERE (f.user_lo = ? OR f.user_hi = ?) AND f.requester_id <> ? AND f.status = 'pending' ORDER BY f.id DESC`, userId, userId, userId).map(withOnline);
    },
    outgoing(userId) {
      return db.all(`SELECT ${USER_COLS}, f.created_at requested_at FROM friendships f
        JOIN users u ON u.id = CASE WHEN f.user_lo = ? THEN f.user_hi ELSE f.user_lo END
        WHERE f.requester_id = ? AND f.status = 'pending' ORDER BY f.id DESC`, userId, userId).map(withOnline);
    },
    incomingCount: (userId) => db.get("SELECT COUNT(*) c FROM friendships WHERE (user_lo = ? OR user_hi = ?) AND requester_id <> ? AND status = 'pending'", userId, userId, userId).c,

    // ---------- Личная блокировка ----------
    /** Заблокировать: дружба и заявки удаляются, писать друг другу нельзя. История переписки сохраняется. */
    block(me, other) {
      if (!other) throw new HttpError(404, 'Участник не найден');
      if (other.id === me.id) throw new HttpError(400, 'Нельзя заблокировать самого себя');
      db.tx(() => {
        db.run('INSERT OR IGNORE INTO user_blocks(blocker_id, blocked_id, created_at) VALUES (?, ?, ?)', me.id, other.id, now());
        const [lo, hi] = pair(me.id, other.id);
        db.run('DELETE FROM friendships WHERE user_lo = ? AND user_hi = ?', lo, hi);
        db.run('DELETE FROM dm_invites WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)', me.id, other.id, other.id, me.id);
      });
      audit?.log('user.blocked', { actorId: me.id, targetType: 'user', targetId: other.id });
      return 'blocked';
    },
    unblock(me, other) {
      if (!other) throw new HttpError(404, 'Участник не найден');
      db.run('DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?', me.id, other.id);
      return status(me.id, other.id);
    },
    iBlocked,
    blockedList(userId) {
      return db.all(`SELECT ${USER_COLS}, b.created_at blocked_at FROM user_blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ? ORDER BY b.created_at DESC`, userId);
    },

    // ---------- Сообщения ----------
    send(me, other, text, { replyTo = null } = {}) {
      if (!other) throw new HttpError(404, 'Участник не найден');
      const body = normBody(text);
      if (!body) throw new HttpError(400, 'Сообщение пустое');
      if (body.length > MESSAGE_MAX) throw new HttpError(400, `Сообщение длиннее ${MESSAGE_MAX} символов`);
      assertCanWrite(me, other);
      antiSpam(me.id);
      // Личная переписка автомодерацией не проверяется: можно выражаться свободно. На конкретные сообщения можно пожаловаться.
      const reply = replyTarget(me.id, other.id, replyTo);
      const at = now();
      const id = Number(db.run('INSERT INTO direct_messages(sender_id, recipient_id, body, created_at, reply_to) VALUES (?, ?, ?, ?, ?)', me.id, other.id, body, at, reply).lastInsertRowid);
      typing.delete(`${me.id}:${other.id}`);
      return api.one(me.id, id);
    },

    /** Одно сообщение в оформленном виде. */
    one(meId, id) { return decorate([db.get('SELECT * FROM direct_messages WHERE id = ?', id)], meId)[0]; },

    /** Фото (с необязательной подписью). Перекодируется в WebP без метаданных, видно только участникам переписки. */
    async sendPhoto(me, other, buf, { caption = '', replyTo = null } = {}) {
      if (!other) throw new HttpError(404, 'Участник не найден');
      const body = normBody(caption);
      if (body.length > 1024) throw new HttpError(400, 'Подпись длиннее 1024 символов');
      if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'Файл пустой');
      if (buf.length > 10 * 1024 * 1024) throw new HttpError(413, 'Фото больше 10 МБ');
      assertCanWrite(me, other);
      const reply = replyTarget(me.id, other.id, replyTo);
      let meta;
      try { meta = await sharp(buf, { limitInputPixels: 60e6 }).metadata(); } catch { throw new HttpError(400, 'Это не изображение или файл повреждён'); }
      if (!IMG_FORMATS.has(meta.format)) throw new HttpError(400, 'Поддерживаются JPG, PNG, WebP, GIF, AVIF');
      antiSpam(me.id);
      const { data, info } = await sharp(buf, { limitInputPixels: 60e6, animated: false }).rotate()
        .resize(1280, 1280, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer({ resolveWithObject: true });
      const name = `dm-${me.id}-${randomToken(12).replace(/[^\w-]/g, '')}.webp`;
      fs.writeFileSync(path.join(mediaDir, name), data, { mode: 0o600 });
      const id = Number(db.run('INSERT INTO direct_messages(sender_id, recipient_id, body, created_at, reply_to, image_file, image_w, image_h) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        me.id, other.id, body, now(), reply, name, info.width, info.height).lastInsertRowid);
      return api.one(me.id, id);
    },
    /** Путь к фото, если `meId` участник этой переписки. */
    photoPath(meId, file) {
      if (!DM_FILE_RE.test(file)) return null;
      const m = db.get('SELECT id FROM direct_messages WHERE image_file = ? AND (sender_id = ? OR recipient_id = ?) AND deleted_at IS NULL', file, meId, meId);
      return m ? path.join(mediaDir, file) : null;
    },

    /** Изменить своё сообщение (не позже 48 часов, не пересланное). */
    edit(me, id, text) {
      const m = ownConvMessage(me.id, id);
      if (m.sender_id !== me.id) throw new HttpError(403, 'Изменять можно только свои сообщения');
      if (m.deleted_at) throw new HttpError(400, 'Сообщение удалено');
      if (m.forwarded_from) throw new HttpError(400, 'Пересланное сообщение изменить нельзя');
      if (now() - m.created_at > EDIT_WINDOW) throw new HttpError(400, 'Сообщение можно изменить только в течение 48 часов');
      const body = normBody(text);
      if (!body && !m.image_file) throw new HttpError(400, 'Сообщение пустое');
      if (body.length > (m.image_file ? 1024 : MESSAGE_MAX)) throw new HttpError(400, 'Слишком длинный текст');
      if (body !== m.body) db.run('UPDATE direct_messages SET body = ?, edited_at = ?, updated_at = ? WHERE id = ?', body, now(), now(), m.id);
      return api.one(me.id, m.id);
    },

    /** Закрепить / открепить сообщение в переписке (видно обоим). */
    pin(me, id, on = true) {
      const m = ownConvMessage(me.id, id);
      if (m.deleted_at) throw new HttpError(400, 'Сообщение удалено');
      db.run('UPDATE direct_messages SET pinned_at = ?, updated_at = ? WHERE id = ?', on ? now() : null, now(), m.id);
      return api.one(me.id, m.id);
    },
    /** Закреплённые сообщения переписки, последнее закреплённое — первым. */
    pinned(meId, otherId) {
      return decorate(db.all(`SELECT m.* FROM direct_messages m WHERE ${convWhere} AND m.pinned_at IS NOT NULL AND m.deleted_at IS NULL ORDER BY m.pinned_at DESC LIMIT 50`, meId, otherId, otherId, meId), meId);
    },

    /** Поиск по тексту переписки (без удалённых и скрытых у себя). */
    search(meId, otherId, q) {
      const query = String(q ?? '').trim().slice(0, 100);
      if (query.length < 2) return [];
      const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      return db.all(`SELECT m.id, m.sender_id, m.body, m.created_at FROM direct_messages m WHERE ${convWhere} AND m.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM dm_hidden h WHERE h.user_id = ? AND h.message_id = m.id)
        AND m.body LIKE ? ESCAPE '\\' ORDER BY m.id DESC LIMIT 50`, meId, otherId, otherId, meId, meId, like)
        .map((m) => ({ id: m.id, mine: m.sender_id === meId, body: m.body.slice(0, 200), created_at: m.created_at }));
    },

    /** «Печатает…» */
    setTyping(me, other) { if (canChat(me.id, other.id)) typing.set(`${me.id}:${other.id}`, now()); },
    isTyping(fromId, toId) {
      const t = typing.get(`${fromId}:${toId}`);
      if (t && now() - t < TYPING_MS) return true;
      if (t) typing.delete(`${fromId}:${toId}`);
      return false;
    },

    /** Первое непрочитанное входящее сообщение (для разделителя «Непрочитанные»). */
    firstUnread: (meId, otherId) => db.get('SELECT MIN(id) id FROM direct_messages WHERE recipient_id = ? AND sender_id = ? AND read_at IS NULL AND deleted_at IS NULL', meId, otherId).id ?? 0,

    /** Закрепить диалог в списке / выключить звук. */
    setChatPref(meId, otherId, { pinned, muted }) {
      db.run('INSERT OR IGNORE INTO dm_chat_prefs(user_id, other_id) VALUES (?, ?)', meId, otherId);
      if (pinned !== undefined) {
        if (pinned && db.get('SELECT COUNT(*) c FROM dm_chat_prefs WHERE user_id = ? AND pinned_at IS NOT NULL AND other_id <> ?', meId, otherId).c >= 5) throw new HttpError(400, 'Закрепить можно не больше 5 чатов');
        db.run('UPDATE dm_chat_prefs SET pinned_at = ? WHERE user_id = ? AND other_id = ?', pinned ? now() : null, meId, otherId);
      }
      if (muted !== undefined) db.run('UPDATE dm_chat_prefs SET muted = ? WHERE user_id = ? AND other_id = ?', muted ? 1 : 0, meId, otherId);
      return api.chatPref(meId, otherId);
    },
    chatPref(meId, otherId) {
      const p = db.get('SELECT pinned_at, muted FROM dm_chat_prefs WHERE user_id = ? AND other_id = ?', meId, otherId);
      return { pinned: Boolean(p?.pinned_at), muted: Boolean(p?.muted) };
    },

    /** Переписка двух участников по возрастанию id без удалённых «у себя»; `after` — только новые, `before` — подгрузка истории. */
    conversation(meId, otherId, { after = 0, before = 0, around = 0, limit = 60 } = {}) {
      const base = `FROM direct_messages m WHERE ((m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?))
        AND NOT EXISTS (SELECT 1 FROM dm_hidden h WHERE h.user_id = ? AND h.message_id = m.id)`;
      const p = [meId, otherId, otherId, meId, meId];
      let rows;
      if (around) {
        const older = db.all(`SELECT m.* ${base} AND m.id <= ? ORDER BY m.id DESC LIMIT ?`, ...p, around, 40).reverse();
        const newer = db.all(`SELECT m.* ${base} AND m.id > ? ORDER BY m.id LIMIT ?`, ...p, around, 40);
        return decorate([...older, ...newer], meId);
      }
      if (after) rows = db.all(`SELECT m.* ${base} AND m.id > ? ORDER BY m.id LIMIT ?`, ...p, after, limit);
      else {
        rows = before
          ? db.all(`SELECT m.* ${base} AND m.id < ? ORDER BY m.id DESC LIMIT ?`, ...p, before, limit)
          : db.all(`SELECT m.* ${base} ORDER BY m.id DESC LIMIT ?`, ...p, limit);
        rows.reverse();
      }
      return decorate(rows, meId);
    },
    /** Сообщения переписки, изменённые после `since` (удаления, реакции) — для живой синхронизации. */
    updatesSince(meId, otherId, since) {
      const rows = db.all(`SELECT m.* FROM direct_messages m WHERE ((m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?))
        AND m.updated_at > ? ORDER BY m.id LIMIT 200`, meId, otherId, otherId, meId, since);
      return decorate(rows, meId);
    },

    /** Поставить или снять реакцию-бегемотика. Только в своей переписке и не на удалённое. */
    react(me, messageId, emoji = 'hippo') {
      const m = ownConvMessage(me.id, messageId);
      if (m.deleted_at) throw new HttpError(400, 'Сообщение удалено');
      if (!REACTIONS.includes(emoji)) throw new HttpError(400, 'Такой реакции нет');
      const had = db.get('SELECT emoji FROM dm_reactions WHERE message_id = ? AND user_id = ?', m.id, me.id);
      db.run('DELETE FROM dm_reactions WHERE message_id = ? AND user_id = ?', m.id, me.id);
      if (had?.emoji !== emoji) db.run('INSERT INTO dm_reactions(message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)', m.id, me.id, emoji, now());
      touch(m.id);
      return api.one(me.id, m.id);
    },

    /** Удалить сообщения: scope 'me' — скрыть у себя (любые), 'all' — у всех (только свои). */
    deleteMessages(me, ids, scope) {
      const list = [...new Set((Array.isArray(ids) ? ids : []).map((x) => Number.parseInt(x, 10)).filter((x) => x > 0))].slice(0, 100);
      if (!list.length) throw new HttpError(400, 'Не выбраны сообщения');
      const msgs = list.map((id) => ownConvMessage(me.id, id));
      if (scope === 'all') {
        if (msgs.some((m) => m.sender_id !== me.id)) throw new HttpError(403, 'У всех можно удалить только свои сообщения');
        const t = now();
        db.tx(() => { for (const m of msgs) { db.run("UPDATE direct_messages SET deleted_at = ?, body = '', pinned_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NULL", t, t, m.id); if (m.image_file) fs.rm(path.join(mediaDir, m.image_file), { force: true }, () => {}); db.run('DELETE FROM dm_reactions WHERE message_id = ?', m.id); } });
      } else {
        db.tx(() => { for (const m of msgs) db.run('INSERT OR IGNORE INTO dm_hidden(user_id, message_id) VALUES (?, ?)', me.id, m.id); });
      }
      return msgs.map((m) => m.id);
    },

    /** Сообщения из своих личных переписок для пересылки (в любой чат). */
    forwardSource(me, ids) {
      const list = [...new Set((Array.isArray(ids) ? ids : []).map((x) => Number.parseInt(x, 10)).filter((x) => x > 0))].slice(0, 20);
      if (!list.length) throw new HttpError(400, 'Не выбраны сообщения');
      const msgs = list.map((id) => ownConvMessage(me.id, id)).sort((x, y) => x.id - y.id);
      if (msgs.some((m) => m.deleted_at)) throw new HttpError(400, 'Удалённые сообщения переслать нельзя');
      return msgs.map((m) => ({ id: m.id, body: m.body, from: m.forwarded_from ?? m.sender_id, image_path: m.image_file ? path.join(mediaDir, m.image_file) : null, image_w: m.image_w, image_h: m.image_h }));
    },
    /** Вставить пересланные сообщения в личную переписку с `to` (правила те же, что для обычной отправки). */
    insertForwarded(me, to, items) {
      if (!to) throw new HttpError(404, 'Участник не найден');
      if (to.id === me.id) throw new HttpError(400, 'Нельзя переслать самому себе');
      assertCanWrite(me, to);
      antiSpam(me.id);
      const t = now();
      return db.tx(() => items.map((x) => {
        let file = null;
        if (x.image_path) {
          file = `dm-${me.id}-${randomToken(12).replace(/[^\w-]/g, '')}.webp`;
          fs.copyFileSync(x.image_path, path.join(mediaDir, file));
        }
        return Number(db.run('INSERT INTO direct_messages(sender_id, recipient_id, body, created_at, forwarded_from, image_file, image_w, image_h) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          me.id, to.id, x.body, t, x.from, file, x.image_w, x.image_h).lastInsertRowid);
      }));
    },

    /** Переслать сообщения другу. Действуют обычные правила: только друзьям, без блокировок. */
    forward(me, to, ids) {
      if (!to) throw new HttpError(404, 'Участник не найден');
      const list = [...new Set((Array.isArray(ids) ? ids : []).map((x) => Number.parseInt(x, 10)).filter((x) => x > 0))].slice(0, 20);
      if (!list.length) throw new HttpError(400, 'Не выбраны сообщения');
      const msgs = list.map((id) => ownConvMessage(me.id, id)).sort((x, y) => x.id - y.id);
      if (msgs.some((m) => m.deleted_at)) throw new HttpError(400, 'Удалённые сообщения переслать нельзя');
      if (to.id === me.id) throw new HttpError(400, 'Нельзя переслать самому себе');
      assertCanWrite(me, to);
      antiSpam(me.id);
      const t = now();
      return db.tx(() => msgs.map((m) => {
        const from = m.forwarded_from ?? m.sender_id;
        let file = null;
        if (m.image_file) {
          file = `dm-${me.id}-${randomToken(12).replace(/[^\w-]/g, '')}.webp`;
          fs.copyFileSync(path.join(mediaDir, m.image_file), path.join(mediaDir, file));
        }
        const id = Number(db.run('INSERT INTO direct_messages(sender_id, recipient_id, body, created_at, forwarded_from, image_file, image_w, image_h) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          me.id, to.id, m.body, t, from, file, m.image_w, m.image_h).lastInsertRowid);
        return id;
      }));
    },

    markRead: (meId, otherId) => db.run('UPDATE direct_messages SET read_at = ? WHERE recipient_id = ? AND sender_id = ? AND read_at IS NULL', now(), meId, otherId),
    /** До какого id собеседник прочитал мои сообщения. */
    readUpTo: (meId, otherId) => db.get('SELECT COALESCE(MAX(id), 0) m FROM direct_messages WHERE sender_id = ? AND recipient_id = ? AND read_at IS NOT NULL', meId, otherId).m,
    unreadMessages: (userId) => db.get(`SELECT COUNT(*) c FROM direct_messages d WHERE d.recipient_id = ? AND d.read_at IS NULL AND d.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM dm_chat_prefs p WHERE p.user_id = d.recipient_id AND p.other_id = d.sender_id AND p.muted = 1)`, userId).c,

    /** Список диалогов: последнее сообщение и число непрочитанных. */
    conversations(userId) {
      return db.all(`WITH last AS (
          SELECT CASE WHEN sender_id = ? THEN recipient_id ELSE sender_id END other_id, MAX(id) last_id
          FROM direct_messages d0 WHERE (sender_id = ? OR recipient_id = ?)
            AND NOT EXISTS (SELECT 1 FROM dm_hidden h WHERE h.user_id = ? AND h.message_id = d0.id) GROUP BY other_id)
        SELECT ${USER_COLS}, CASE WHEN m.deleted_at IS NOT NULL THEN 'Сообщение удалено' WHEN m.image_file IS NOT NULL THEN '🖼 ' || COALESCE(NULLIF(m.body, ''), 'Фото') ELSE m.body END last_body,
          p.pinned_at chat_pinned, COALESCE(p.muted, 0) muted, m.sender_id last_sender, m.created_at last_at,
          (SELECT COUNT(*) FROM direct_messages d WHERE d.recipient_id = ? AND d.sender_id = u.id AND d.read_at IS NULL) unread,
          (SELECT status FROM friendships f WHERE f.user_lo = MIN(?, u.id) AND f.user_hi = MAX(?, u.id)) fstatus
        FROM last JOIN direct_messages m ON m.id = last.last_id JOIN users u ON u.id = last.other_id
        LEFT JOIN dm_chat_prefs p ON p.user_id = ? AND p.other_id = u.id
        ORDER BY p.pinned_at IS NULL, p.pinned_at DESC, m.id DESC LIMIT 100`, userId, userId, userId, userId, userId, userId, userId, userId).map((r) => withOnline({ ...r, last_body: emojiPlain(r.last_body), cstatus: chatStatus(userId, r.id) }));
    },
  };
  return api;
}
