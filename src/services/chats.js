import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { now } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { randomToken } from '../lib/crypto.js';
import { emojiPlain } from '../lib/emoji.js';
import { avatar } from '../lib/view.js';
import { MESSAGE_MAX, REACTIONS, EDIT_WINDOW } from './friends.js';

/**
 * Беседы (групповые чаты).
 * Роли: owner — создатель (один), admin — управляет участниками и закреплёнными, member — пишет.
 * Друга добавляют в беседу сразу; остальным приходит приглашение, которое нужно принять.
 */
export const CHAT_MAX_MEMBERS = 200;
export const CHAT_FILE_RE = /^gm-\d+-[\w-]+\.webp$/;
const TITLE_MAX = 64;
const ABOUT_MAX = 300;
const TYPING_MS = 5000;
const ONLINE_MS = 3 * 60_000;
const IMG_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif']);
const USER_COLS = 'u.id, u.username, u.display_name, u.avatar_hue, u.avatar_file, u.is_official, u.dev_rank, u.role site_role, u.is_system, u.last_seen_at, u.hide_online, u.status user_status';
const RANK = { owner: 3, admin: 2, member: 1 };

export function createChats({ db, config, notifications, friends, audit }) {
  const mediaDir = path.join(config?.dataDir ?? 'data', 'dm-media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const typing = new Map(); // chatId -> Map(userId -> время)
  const normBody = (text) => String(text ?? '').replace(/\r\n?/g, '\n').trim();
  const online = (u) => Boolean(u && !u.hide_online && u.last_seen_at && Date.now() - u.last_seen_at < ONLINE_MS);
  const nameOf = (u) => u?.display_name || u?.username || 'удалённый участник';

  const chatRow = (id) => db.get('SELECT * FROM chats WHERE id = ? AND deleted_at IS NULL', Number(id));
  const memberRow = (chatId, userId) => db.get('SELECT * FROM chat_members WHERE chat_id = ? AND user_id = ?', chatId, userId);
  const activeCount = (chatId) => db.get("SELECT COUNT(*) c FROM chat_members WHERE chat_id = ? AND status = 'active'", chatId).c;

  /** Беседа и членство `me` в ней; без активного членства — 404 (существование чужих бесед не раскрываем). */
  function access(me, chatId, { allowInvited = false } = {}) {
    const chat = chatRow(chatId);
    const m = chat && memberRow(chat.id, me.id);
    if (!chat || !m || (m.status !== 'active' && !(allowInvited && m.status === 'invited'))) throw new HttpError(404, 'Беседа не найдена');
    return { chat, m };
  }
  const assertRole = (m, role, text = 'Это могут только администраторы беседы') => { if (RANK[m.role] < RANK[role]) throw new HttpError(403, text); };

  /** Системное сообщение («X добавил(а) Y»). */
  function sys(chatId, actorId, body) {
    const t = now();
    db.run("INSERT INTO chat_messages(chat_id, sender_id, kind, body, created_at, updated_at) VALUES (?, ?, 'system', ?, ?, ?)", chatId, actorId, body, t, t);
    db.run('UPDATE chats SET updated_at = ? WHERE id = ?', t, chatId);
  }

  // ---------- Сообщения: оформление для шаблона и JSON ----------
  function decorate(rows, meId) {
    const users = new Map();
    const userOf = (id) => {
      if (!id) return null;
      if (!users.has(id)) users.set(id, db.get('SELECT id, username, display_name, avatar_hue, avatar_file, is_official, dev_rank FROM users WHERE id = ?', id) ?? null);
      return users.get(id);
    };
    return rows.map((m) => {
      const del = Boolean(m.deleted_at);
      const groups = [];
      if (!del) {
        for (const r of db.all('SELECT user_id, emoji FROM chat_reactions WHERE message_id = ? ORDER BY created_at', m.id)) {
          let g = groups.find((x) => x.emoji === r.emoji);
          if (!g) groups.push(g = { emoji: r.emoji, count: 0, mine: false });
          g.count++;
          if (r.user_id === meId) g.mine = true;
        }
      }
      let reply = null;
      if (m.reply_to && !del) {
        const o = db.get('SELECT id, sender_id, body, deleted_at, image_file FROM chat_messages WHERE id = ? AND chat_id = ?', m.reply_to, m.chat_id);
        if (o) reply = { id: o.id, mine: o.sender_id === meId, name: userOf(o.sender_id)?.username ?? 'удалённый участник', body: o.deleted_at ? 'Сообщение удалено' : (o.body || (o.image_file ? 'Фото' : '')).slice(0, 140), photo: Boolean(o.image_file && !o.deleted_at), deleted: Boolean(o.deleted_at) };
      }
      const s = userOf(m.sender_id);
      return {
        id: m.id, chat_id: m.chat_id, sender_id: m.sender_id, kind: m.kind, created_at: m.created_at,
        mine: m.sender_id === meId && m.kind !== 'system',
        body: del ? '' : m.body,
        deleted: del,
        reactions: groups,
        forwarded_name: m.forwarded_from && !del ? (userOf(m.forwarded_from)?.username ?? 'удалённый участник') : null,
        edited: Boolean(m.edited_at) && !del,
        pinned: Boolean(m.pinned_at) && !del,
        image: m.image_file && !del ? { url: `/me/chat-media/${m.image_file}`, w: m.image_w, h: m.image_h } : null,
        reply,
        sender: s ? { username: s.username, name: nameOf(s), hue: Number(s.avatar_hue ?? 220) % 360, avatar: avatar(s, 32) } : null,
      };
    });
  }
  const one = (meId, id) => decorate([db.get('SELECT * FROM chat_messages WHERE id = ?', id)], meId)[0];
  const touch = (id) => db.run('UPDATE chat_messages SET updated_at = ? WHERE id = ?', now(), id);
  function ownMessage(chatId, id) {
    const m = db.get("SELECT * FROM chat_messages WHERE id = ? AND chat_id = ? AND kind = 'text'", Number(id), chatId);
    if (!m) throw new HttpError(404, 'Сообщение не найдено');
    return m;
  }
  function replyTarget(chatId, id) {
    if (!id) return null;
    const o = db.get("SELECT id FROM chat_messages WHERE id = ? AND chat_id = ? AND kind = 'text' AND deleted_at IS NULL", Number(id), chatId);
    if (!o) throw new HttpError(400, 'Сообщение для ответа не найдено');
    return o.id;
  }
  const visible = 'NOT EXISTS (SELECT 1 FROM chat_hidden h WHERE h.user_id = ? AND h.message_id = m.id)';

  /** Пригласить или сразу добавить одного участника. Возвращает 'added' | 'invited' | 'already'. */
  function addOne(me, chat, target) {
    if (!target || target.is_system || target.status === 'banned') throw new HttpError(400, `@${target?.username ?? '?'}: этого участника нельзя добавить`);
    if (target.id === me.id) return 'already';
    if (friends.iBlocked(target.id, me.id)) throw new HttpError(403, `@${target.username} ограничил(а) приглашения от вас`);
    if (friends.iBlocked(me.id, target.id)) throw new HttpError(403, `Вы заблокировали @${target.username}`);
    const cur = memberRow(chat.id, target.id);
    if (cur?.status === 'active') return 'already';
    if (cur?.status === 'invited') return 'invited';
    if (activeCount(chat.id) >= CHAT_MAX_MEMBERS) throw new HttpError(400, `В беседе может быть не больше ${CHAT_MAX_MEMBERS} участников`);
    const direct = friends.areFriends(me.id, target.id);
    const t = now();
    db.run(`INSERT INTO chat_members(chat_id, user_id, role, status, invited_by, joined_at, created_at, last_read_id) VALUES (?, ?, 'member', ?, ?, ?, ?, 0)
      ON CONFLICT(chat_id, user_id) DO UPDATE SET role = 'member', status = excluded.status, invited_by = excluded.invited_by, joined_at = excluded.joined_at, muted = 0, pinned_at = NULL`,
    chat.id, target.id, direct ? 'active' : 'invited', me.id, direct ? t : null, t);
    if (direct) {
      // новые участники видят историю с момента вступления непрочитанной только с этой точки
      const last = db.get('SELECT COALESCE(MAX(id), 0) id FROM chat_messages WHERE chat_id = ?', chat.id).id;
      db.run('UPDATE chat_members SET last_read_id = ? WHERE chat_id = ? AND user_id = ?', last, chat.id, target.id);
      sys(chat.id, me.id, `@${me.username} добавил(а) @${target.username}`);
      notifications.push(target.id, { kind: 'friend', actorId: me.id, text: `@${me.username} добавил(а) вас в беседу «${chat.title}»`, link: `/messenger/g/${chat.id}` });
      return 'added';
    }
    notifications.push(target.id, { kind: 'friend', actorId: me.id, text: `@${me.username} приглашает вас в беседу «${chat.title}»`, link: `/messenger/g/${chat.id}` });
    return 'invited';
  }

  const api = {
    REACTIONS,
    access,
    get: chatRow,

    // ---------- Беседа ----------
    create(me, { title, about = '', members = [] }) {
      const t0 = normBody(title).replace(/\s+/g, ' ');
      if (!t0) throw new HttpError(400, 'Введите название беседы');
      if (t0.length > TITLE_MAX) throw new HttpError(400, `Название длиннее ${TITLE_MAX} символов`);
      const ab = normBody(about).slice(0, ABOUT_MAX);
      const own = db.get("SELECT COUNT(*) c FROM chats WHERE owner_id = ? AND deleted_at IS NULL", me.id).c;
      if (own >= 50) throw new HttpError(429, 'Можно создать не больше 50 бесед');
      const list = [...new Map(members.filter(Boolean).map((u) => [u.id, u])).values()].slice(0, CHAT_MAX_MEMBERS - 1);
      return db.tx(() => {
        const t = now();
        const id = Number(db.run('INSERT INTO chats(title, about, hue, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', t0, ab, Math.floor(Math.random() * 360), me.id, t, t).lastInsertRowid);
        db.run("INSERT INTO chat_members(chat_id, user_id, role, status, joined_at, created_at) VALUES (?, ?, 'owner', 'active', ?, ?)", id, me.id, t, t);
        sys(id, me.id, `@${me.username} создал(а) беседу «${t0}»`);
        const chat = chatRow(id);
        const results = list.map((u) => { try { return { username: u.username, result: addOne(me, chat, u) }; } catch (err) { return { username: u.username, error: err.message }; } });
        audit?.log('chat.create', { actorId: me.id, targetType: 'chat', targetId: id });
        return { id, results };
      });
    },

    /** Беседа с участниками — для шапки и панели «Информация». */
    details(me, chatId) {
      const { chat, m } = access(me, chatId, { allowInvited: true });
      const members = db.all(`SELECT ${USER_COLS}, cm.role, cm.status, cm.joined_at, cm.invited_by FROM chat_members cm JOIN users u ON u.id = cm.user_id
        WHERE cm.chat_id = ? AND cm.status IN ('active','invited') ORDER BY cm.status, CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.username COLLATE NOCASE`, chat.id)
        .map((u) => ({ ...u, online: online(u) }));
      const active = members.filter((x) => x.status === 'active');
      return {
        chat, me: m, members: active, invited: members.filter((x) => x.status === 'invited'),
        onlineCount: active.filter((x) => x.online).length,
        canManage: RANK[m.role] >= RANK.admin, isOwner: m.role === 'owner',
      };
    },

    update(me, chatId, { title, about }) {
      const { chat, m } = access(me, chatId);
      assertRole(m, 'admin');
      if (title !== undefined) {
        const t0 = normBody(title).replace(/\s+/g, ' ');
        if (!t0) throw new HttpError(400, 'Введите название беседы');
        if (t0.length > TITLE_MAX) throw new HttpError(400, `Название длиннее ${TITLE_MAX} символов`);
        if (t0 !== chat.title) { db.run('UPDATE chats SET title = ? WHERE id = ?', t0, chat.id); sys(chat.id, me.id, `@${me.username} переименовал(а) беседу в «${t0}»`); }
      }
      if (about !== undefined) db.run('UPDATE chats SET about = ? WHERE id = ?', normBody(about).slice(0, ABOUT_MAX), chat.id);
      return chatRow(chat.id);
    },

    /** Добавить участников (друзей — сразу, остальных — приглашением). Писать в беседу может любой её участник. */
    addMembers(me, chatId, targets) {
      const { chat } = access(me, chatId);
      const list = [...new Map(targets.filter(Boolean).map((u) => [u.id, u])).values()].slice(0, 50);
      if (!list.length) throw new HttpError(400, 'Выберите, кого добавить');
      return db.tx(() => list.map((u) => { try { return { username: u.username, result: addOne(me, chat, u) }; } catch (err) { return { username: u.username, error: err.message }; } }));
    },

    acceptInvite(me, chatId) {
      const chat = chatRow(chatId);
      const m = chat && memberRow(chat.id, me.id);
      if (!m || m.status !== 'invited') throw new HttpError(404, 'Приглашение не найдено');
      if (activeCount(chat.id) >= CHAT_MAX_MEMBERS) throw new HttpError(400, 'В беседе уже максимум участников');
      const last = db.get('SELECT COALESCE(MAX(id), 0) id FROM chat_messages WHERE chat_id = ?', chat.id).id;
      db.run("UPDATE chat_members SET status = 'active', joined_at = ?, last_read_id = ? WHERE chat_id = ? AND user_id = ?", now(), last, chat.id, me.id);
      sys(chat.id, me.id, `@${me.username} присоединился(-ась) к беседе`);
      return chat;
    },
    declineInvite(me, chatId) {
      const m = memberRow(Number(chatId), me.id);
      if (!m || m.status !== 'invited') throw new HttpError(404, 'Приглашение не найдено');
      db.run("DELETE FROM chat_members WHERE chat_id = ? AND user_id = ? AND status = 'invited'", Number(chatId), me.id);
    },

    /** Исключить участника или отозвать приглашение. Владелец — кого угодно, администратор — обычных участников. */
    removeMember(me, chatId, target) {
      const { chat, m } = access(me, chatId);
      if (!target) throw new HttpError(404, 'Участник не найден');
      if (target.id === me.id) return api.leave(me, chatId);
      const tm = memberRow(chat.id, target.id);
      if (!tm || !['active', 'invited'].includes(tm.status)) throw new HttpError(404, 'Этого участника нет в беседе');
      assertRole(m, 'admin');
      if (RANK[tm.role] >= RANK[m.role]) throw new HttpError(403, 'Нельзя исключить участника с такой же или более высокой ролью');
      if (tm.status === 'invited') { db.run('DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?', chat.id, target.id); return 'uninvited'; }
      db.run("UPDATE chat_members SET status = 'removed', role = 'member', pinned_at = NULL WHERE chat_id = ? AND user_id = ?", chat.id, target.id);
      sys(chat.id, me.id, `@${me.username} исключил(а) @${target.username}`);
      typing.get(chat.id)?.delete(target.id);
      return 'removed';
    },

    /** Назначить или снять администратора, передать владение (только владелец). */
    setRole(me, chatId, target, role) {
      const { chat, m } = access(me, chatId);
      assertRole(m, 'owner', 'Роли меняет только владелец беседы');
      if (!target || target.id === me.id) throw new HttpError(400, 'Выберите другого участника');
      const tm = memberRow(chat.id, target.id);
      if (tm?.status !== 'active') throw new HttpError(404, 'Этого участника нет в беседе');
      if (!['admin', 'member', 'owner'].includes(role)) throw new HttpError(400, 'Неизвестная роль');
      db.tx(() => {
        if (role === 'owner') {
          db.run("UPDATE chat_members SET role = 'admin' WHERE chat_id = ? AND user_id = ?", chat.id, me.id);
          db.run("UPDATE chat_members SET role = 'owner' WHERE chat_id = ? AND user_id = ?", chat.id, target.id);
          db.run('UPDATE chats SET owner_id = ? WHERE id = ?', target.id, chat.id);
          sys(chat.id, me.id, `@${me.username} передал(а) владение беседой @${target.username}`);
        } else {
          db.run('UPDATE chat_members SET role = ? WHERE chat_id = ? AND user_id = ?', role, chat.id, target.id);
          sys(chat.id, me.id, role === 'admin' ? `@${me.username} назначил(а) @${target.username} администратором` : `@${me.username} снял(а) с @${target.username} права администратора`);
        }
      });
      return role;
    },

    /** Выйти. Владелец передаёт беседу администратору или самому давнему участнику; пустая беседа удаляется. */
    leave(me, chatId) {
      const { chat, m } = access(me, chatId);
      db.tx(() => {
        db.run("UPDATE chat_members SET status = 'left', role = 'member', pinned_at = NULL WHERE chat_id = ? AND user_id = ?", chat.id, me.id);
        sys(chat.id, me.id, `@${me.username} покинул(а) беседу`);
        if (m.role === 'owner') {
          const next = db.get(`SELECT user_id FROM chat_members WHERE chat_id = ? AND status = 'active'
            ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, joined_at LIMIT 1`, chat.id);
          if (next) {
            db.run("UPDATE chat_members SET role = 'owner' WHERE chat_id = ? AND user_id = ?", chat.id, next.user_id);
            db.run('UPDATE chats SET owner_id = ? WHERE id = ?', next.user_id, chat.id);
          } else {
            db.run('UPDATE chats SET deleted_at = ?, invite_token = NULL WHERE id = ?', now(), chat.id);
          }
        }
      });
      typing.get(chat.id)?.delete(me.id);
      return 'left';
    },

    /** Ссылка-приглашение: создать (или пересоздать) и отключить. Только администраторы. */
    inviteLink(me, chatId, { reset = false } = {}) {
      const { chat, m } = access(me, chatId);
      assertRole(m, 'admin');
      if (chat.invite_token && !reset) return chat.invite_token;
      const token = randomToken(16).replace(/[^\w-]/g, '').slice(0, 22);
      db.run('UPDATE chats SET invite_token = ? WHERE id = ?', token, chat.id);
      return token;
    },
    revokeLink(me, chatId) {
      const { chat, m } = access(me, chatId);
      assertRole(m, 'admin');
      db.run('UPDATE chats SET invite_token = NULL WHERE id = ?', chat.id);
    },
    byToken: (token) => (/^[\w-]{10,40}$/.test(String(token)) ? db.get('SELECT * FROM chats WHERE invite_token = ? AND deleted_at IS NULL', String(token)) : null),
    joinByToken(me, token) {
      const chat = api.byToken(token);
      if (!chat) throw new HttpError(404, 'Ссылка-приглашение недействительна или отключена');
      const cur = memberRow(chat.id, me.id);
      if (cur?.status === 'active') return chat;
      if (cur?.status === 'removed') throw new HttpError(403, 'Вас исключили из этой беседы — вернуть может только администратор');
      const owner = chat.owner_id && db.get('SELECT id FROM users WHERE id = ?', chat.owner_id);
      if (owner && friends.iBlocked(owner.id, me.id)) throw new HttpError(403, 'Вступить в эту беседу нельзя');
      if (activeCount(chat.id) >= CHAT_MAX_MEMBERS) throw new HttpError(400, 'В беседе уже максимум участников');
      const t = now();
      const last = db.get('SELECT COALESCE(MAX(id), 0) id FROM chat_messages WHERE chat_id = ?', chat.id).id;
      db.run(`INSERT INTO chat_members(chat_id, user_id, role, status, joined_at, created_at, last_read_id) VALUES (?, ?, 'member', 'active', ?, ?, ?)
        ON CONFLICT(chat_id, user_id) DO UPDATE SET role = 'member', status = 'active', joined_at = excluded.joined_at, last_read_id = excluded.last_read_id, muted = 0, pinned_at = NULL`, chat.id, me.id, t, t, last);
      sys(chat.id, me.id, `@${me.username} вступил(а) по ссылке-приглашению`);
      return chat;
    },

    // ---------- Список ----------
    /** Беседы участника с последним сообщением и числом непрочитанных. */
    list(userId) {
      return db.all(`SELECT c.id, c.title, c.hue, c.created_at, cm.role, cm.muted, cm.pinned_at chat_pinned, cm.last_read_id,
          (SELECT COUNT(*) FROM chat_members x WHERE x.chat_id = c.id AND x.status = 'active') members,
          lm.id last_id, lm.body last_body, lm.kind last_kind, lm.deleted_at last_deleted, lm.image_file last_image, lm.created_at last_at, lm.sender_id last_sender,
          lu.username last_username, lu.display_name last_name,
          (SELECT COUNT(*) FROM chat_messages u WHERE u.chat_id = c.id AND u.id > cm.last_read_id AND u.kind = 'text' AND u.deleted_at IS NULL AND (u.sender_id IS NULL OR u.sender_id <> ?)
            AND NOT EXISTS (SELECT 1 FROM chat_hidden h WHERE h.user_id = ? AND h.message_id = u.id)) unread
        FROM chat_members cm JOIN chats c ON c.id = cm.chat_id AND c.deleted_at IS NULL
        LEFT JOIN chat_messages lm ON lm.id = (SELECT MAX(m.id) FROM chat_messages m WHERE m.chat_id = c.id AND NOT EXISTS (SELECT 1 FROM chat_hidden h WHERE h.user_id = ? AND h.message_id = m.id))
        LEFT JOIN users lu ON lu.id = lm.sender_id
        WHERE cm.user_id = ? AND cm.status = 'active'
        ORDER BY cm.pinned_at IS NULL, cm.pinned_at DESC, COALESCE(lm.created_at, c.created_at) DESC LIMIT 200`, userId, userId, userId, userId)
        .map((r) => ({
          ...r,
          last_body: r.last_deleted ? 'Сообщение удалено' : r.last_image ? `🖼 ${emojiPlain(r.last_body) || 'Фото'}` : emojiPlain(r.last_body ?? ''),
        }));
    },
    invitations(userId) {
      return db.all(`SELECT c.id, c.title, c.hue, cm.created_at invited_at, iu.username inviter,
          (SELECT COUNT(*) FROM chat_members x WHERE x.chat_id = c.id AND x.status = 'active') members
        FROM chat_members cm JOIN chats c ON c.id = cm.chat_id AND c.deleted_at IS NULL LEFT JOIN users iu ON iu.id = cm.invited_by
        WHERE cm.user_id = ? AND cm.status = 'invited' ORDER BY cm.created_at DESC LIMIT 50`, userId);
    },
    invitationCount: (userId) => db.get("SELECT COUNT(*) c FROM chat_members cm JOIN chats c ON c.id = cm.chat_id AND c.deleted_at IS NULL WHERE cm.user_id = ? AND cm.status = 'invited'", userId).c,
    /** Непрочитанные во всех беседах без звука не считаются (как и в личных). */
    unreadTotal: (userId) => db.get(`SELECT COUNT(*) c FROM chat_members cm JOIN chats c ON c.id = cm.chat_id AND c.deleted_at IS NULL
        JOIN chat_messages m ON m.chat_id = cm.chat_id AND m.id > cm.last_read_id AND m.kind = 'text' AND m.deleted_at IS NULL AND (m.sender_id IS NULL OR m.sender_id <> cm.user_id)
        WHERE cm.user_id = ? AND cm.status = 'active' AND cm.muted = 0`, userId).c,

    setPref(me, chatId, { pinned, muted }) {
      const { chat } = access(me, chatId);
      if (pinned !== undefined) {
        if (pinned && db.get('SELECT COUNT(*) c FROM chat_members WHERE user_id = ? AND pinned_at IS NOT NULL AND chat_id <> ?', me.id, chat.id).c >= 5) throw new HttpError(400, 'Закрепить можно не больше 5 бесед');
        db.run('UPDATE chat_members SET pinned_at = ? WHERE chat_id = ? AND user_id = ?', pinned ? now() : null, chat.id, me.id);
      }
      if (muted !== undefined) db.run('UPDATE chat_members SET muted = ? WHERE chat_id = ? AND user_id = ?', muted ? 1 : 0, chat.id, me.id);
      return api.pref(me.id, chat.id);
    },
    pref(meId, chatId) {
      const p = memberRow(chatId, meId);
      return { pinned: Boolean(p?.pinned_at), muted: Boolean(p?.muted) };
    },

    // ---------- Сообщения ----------
    send(me, chatId, text, { replyTo = null } = {}) {
      const { chat } = access(me, chatId);
      const body = normBody(text);
      if (!body) throw new HttpError(400, 'Сообщение пустое');
      if (body.length > MESSAGE_MAX) throw new HttpError(400, `Сообщение длиннее ${MESSAGE_MAX} символов`);
      friends.antiSpam(me.id);
      const reply = replyTarget(chat.id, replyTo);
      const t = now();
      const id = Number(db.run('INSERT INTO chat_messages(chat_id, sender_id, body, reply_to, created_at) VALUES (?, ?, ?, ?, ?)', chat.id, me.id, body, reply, t).lastInsertRowid);
      db.run('UPDATE chats SET updated_at = ? WHERE id = ?', t, chat.id);
      db.run('UPDATE chat_members SET last_read_id = ? WHERE chat_id = ? AND user_id = ?', id, chat.id, me.id);
      typing.get(chat.id)?.delete(me.id);
      return one(me.id, id);
    },
    async sendPhoto(me, chatId, buf, { caption = '', replyTo = null } = {}) {
      const { chat } = access(me, chatId);
      const body = normBody(caption);
      if (body.length > 1024) throw new HttpError(400, 'Подпись длиннее 1024 символов');
      if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'Файл пустой');
      if (buf.length > 10 * 1024 * 1024) throw new HttpError(413, 'Фото больше 10 МБ');
      const reply = replyTarget(chat.id, replyTo);
      let meta;
      try { meta = await sharp(buf, { limitInputPixels: 60e6 }).metadata(); } catch { throw new HttpError(400, 'Это не изображение или файл повреждён'); }
      if (!IMG_FORMATS.has(meta.format)) throw new HttpError(400, 'Поддерживаются JPG, PNG, WebP, GIF, AVIF');
      friends.antiSpam(me.id);
      const { data, info } = await sharp(buf, { limitInputPixels: 60e6, animated: false }).rotate()
        .resize(1280, 1280, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer({ resolveWithObject: true });
      const name = `gm-${chat.id}-${randomToken(12).replace(/[^\w-]/g, '')}.webp`;
      fs.writeFileSync(path.join(mediaDir, name), data, { mode: 0o600 });
      const t = now();
      const id = Number(db.run('INSERT INTO chat_messages(chat_id, sender_id, body, reply_to, image_file, image_w, image_h, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        chat.id, me.id, body, reply, name, info.width, info.height, t).lastInsertRowid);
      db.run('UPDATE chats SET updated_at = ? WHERE id = ?', t, chat.id);
      db.run('UPDATE chat_members SET last_read_id = ? WHERE chat_id = ? AND user_id = ?', id, chat.id, me.id);
      return one(me.id, id);
    },
    /** Путь к фото, если `meId` — активный участник беседы. */
    photoPath(meId, file) {
      if (!CHAT_FILE_RE.test(file)) return null;
      const m = db.get(`SELECT 1 FROM chat_messages m JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ? AND cm.status = 'active'
        WHERE m.image_file = ? AND m.deleted_at IS NULL`, meId, file);
      return m ? path.join(mediaDir, file) : null;
    },
    /** Пересланные сообщения: уже проверенные копии из личной переписки или другой беседы. */
    insertForwarded(me, chatId, items) {
      const { chat } = access(me, chatId);
      friends.antiSpam(me.id);
      const t = now();
      const ids = db.tx(() => items.map((x) => {
        let file = null;
        if (x.image_path) {
          file = `gm-${chat.id}-${randomToken(12).replace(/[^\w-]/g, '')}.webp`;
          fs.copyFileSync(x.image_path, path.join(mediaDir, file));
        }
        return Number(db.run('INSERT INTO chat_messages(chat_id, sender_id, body, forwarded_from, image_file, image_w, image_h, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          chat.id, me.id, x.body, x.from, file, x.image_w, x.image_h, t).lastInsertRowid);
      }));
      db.run('UPDATE chats SET updated_at = ? WHERE id = ?', t, chat.id);
      return ids;
    },
    /** Сообщения беседы для пересылки (проверка, что они видны `me`). */
    forwardSource(me, chatId, ids) {
      const { chat } = access(me, chatId);
      return ids.map((id) => {
        const m = ownMessage(chat.id, id);
        if (m.deleted_at) throw new HttpError(400, 'Удалённые сообщения переслать нельзя');
        return { id: m.id, body: m.body, from: m.forwarded_from ?? m.sender_id, image_path: m.image_file ? path.join(mediaDir, m.image_file) : null, image_w: m.image_w, image_h: m.image_h };
      }).sort((a, b) => a.id - b.id);
    },

    edit(me, chatId, id, text) {
      const { chat } = access(me, chatId);
      const m = ownMessage(chat.id, id);
      if (m.sender_id !== me.id) throw new HttpError(403, 'Изменять можно только свои сообщения');
      if (m.deleted_at) throw new HttpError(400, 'Сообщение удалено');
      if (m.forwarded_from) throw new HttpError(400, 'Пересланное сообщение изменить нельзя');
      if (now() - m.created_at > EDIT_WINDOW) throw new HttpError(400, 'Сообщение можно изменить только в течение 48 часов');
      const body = normBody(text);
      if (!body && !m.image_file) throw new HttpError(400, 'Сообщение пустое');
      if (body.length > (m.image_file ? 1024 : MESSAGE_MAX)) throw new HttpError(400, 'Слишком длинный текст');
      if (body !== m.body) db.run('UPDATE chat_messages SET body = ?, edited_at = ?, updated_at = ? WHERE id = ?', body, now(), now(), m.id);
      return one(me.id, m.id);
    },
    /** Закреплять в беседе могут администраторы и владелец. */
    pin(me, chatId, id, on = true) {
      const { chat, m: mem } = access(me, chatId);
      assertRole(mem, 'admin', 'Закреплять сообщения могут администраторы беседы');
      const m = ownMessage(chat.id, id);
      if (m.deleted_at) throw new HttpError(400, 'Сообщение удалено');
      db.run('UPDATE chat_messages SET pinned_at = ?, updated_at = ? WHERE id = ?', on ? now() : null, now(), m.id);
      return one(me.id, m.id);
    },
    pinned(meId, chatId) {
      return decorate(db.all("SELECT m.* FROM chat_messages m WHERE m.chat_id = ? AND m.kind = 'text' AND m.pinned_at IS NOT NULL AND m.deleted_at IS NULL ORDER BY m.pinned_at DESC LIMIT 50", chatId), meId);
    },
    react(me, chatId, id, emoji = 'hippo') {
      const { chat } = access(me, chatId);
      const m = ownMessage(chat.id, id);
      if (m.deleted_at) throw new HttpError(400, 'Сообщение удалено');
      if (!REACTIONS.includes(emoji)) throw new HttpError(400, 'Такой реакции нет');
      const had = db.get('SELECT emoji FROM chat_reactions WHERE message_id = ? AND user_id = ?', m.id, me.id);
      db.run('DELETE FROM chat_reactions WHERE message_id = ? AND user_id = ?', m.id, me.id);
      if (had?.emoji !== emoji) db.run('INSERT INTO chat_reactions(message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)', m.id, me.id, emoji, now());
      touch(m.id);
      return one(me.id, m.id);
    },
    /** 'me' — скрыть у себя (любые), 'all' — удалить у всех (свои; администратор — любые, кроме сообщений владельца). */
    deleteMessages(me, chatId, ids, scope) {
      const { chat, m: mem } = access(me, chatId);
      const list = [...new Set((Array.isArray(ids) ? ids : []).map((x) => Number.parseInt(x, 10)).filter((x) => x > 0))].slice(0, 100);
      if (!list.length) throw new HttpError(400, 'Не выбраны сообщения');
      const msgs = list.map((id) => ownMessage(chat.id, id));
      if (scope === 'all') {
        for (const m of msgs) {
          if (m.sender_id === me.id) continue;
          if (RANK[mem.role] < RANK.admin) throw new HttpError(403, 'У всех можно удалить только свои сообщения');
          const sm = m.sender_id && memberRow(chat.id, m.sender_id);
          if (sm && sm.status === 'active' && RANK[sm.role] >= RANK[mem.role]) throw new HttpError(403, 'Нельзя удалить сообщение участника с такой же или более высокой ролью');
        }
        const t = now();
        db.tx(() => {
          for (const m of msgs) {
            db.run("UPDATE chat_messages SET deleted_at = ?, body = '', pinned_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NULL", t, t, m.id);
            if (m.image_file) fs.rm(path.join(mediaDir, m.image_file), { force: true }, () => {});
            db.run('DELETE FROM chat_reactions WHERE message_id = ?', m.id);
          }
        });
        if (msgs.some((m) => m.sender_id !== me.id)) audit?.log('chat.delete_messages', { actorId: me.id, targetType: 'chat', targetId: chat.id, meta: { ids: msgs.map((m) => m.id) } });
      } else {
        db.tx(() => { for (const m of msgs) db.run('INSERT OR IGNORE INTO chat_hidden(user_id, message_id) VALUES (?, ?)', me.id, m.id); });
      }
      return msgs.map((m) => m.id);
    },
    search(me, chatId, q) {
      const { chat } = access(me, chatId);
      const query = String(q ?? '').trim().slice(0, 100);
      if (query.length < 2) return [];
      const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      return db.all(`SELECT m.id, m.sender_id, m.body, m.created_at, u.username FROM chat_messages m LEFT JOIN users u ON u.id = m.sender_id
        WHERE m.chat_id = ? AND m.kind = 'text' AND m.deleted_at IS NULL AND ${visible} AND m.body LIKE ? ESCAPE '\\' ORDER BY m.id DESC LIMIT 50`, chat.id, me.id, like)
        .map((m) => ({ id: m.id, mine: m.sender_id === me.id, name: m.username, body: m.body.slice(0, 200), created_at: m.created_at }));
    },

    conversation(me, chatId, { after = 0, before = 0, around = 0, limit = 60 } = {}) {
      const { chat } = access(me, chatId);
      const base = `FROM chat_messages m WHERE m.chat_id = ? AND ${visible}`;
      const p = [chat.id, me.id];
      if (around) {
        const older = db.all(`SELECT m.* ${base} AND m.id <= ? ORDER BY m.id DESC LIMIT ?`, ...p, around, 40).reverse();
        const newer = db.all(`SELECT m.* ${base} AND m.id > ? ORDER BY m.id LIMIT ?`, ...p, around, 40);
        return decorate([...older, ...newer], me.id);
      }
      let rows;
      if (after) rows = db.all(`SELECT m.* ${base} AND m.id > ? ORDER BY m.id LIMIT ?`, ...p, after, limit);
      else {
        rows = before ? db.all(`SELECT m.* ${base} AND m.id < ? ORDER BY m.id DESC LIMIT ?`, ...p, before, limit)
          : db.all(`SELECT m.* ${base} ORDER BY m.id DESC LIMIT ?`, ...p, limit);
        rows.reverse();
      }
      return decorate(rows, me.id);
    },
    updatesSince(me, chatId, since) {
      const { chat } = access(me, chatId);
      return decorate(db.all('SELECT m.* FROM chat_messages m WHERE m.chat_id = ? AND m.updated_at > ? ORDER BY m.id LIMIT 200', chat.id, since), me.id);
    },
    firstUnread(me, chatId) {
      const { chat, m } = access(me, chatId);
      return db.get("SELECT MIN(id) id FROM chat_messages WHERE chat_id = ? AND id > ? AND kind = 'text' AND deleted_at IS NULL AND (sender_id IS NULL OR sender_id <> ?)", chat.id, m.last_read_id, me.id).id ?? 0;
    },
    markRead(me, chatId) {
      const { chat } = access(me, chatId);
      const last = db.get('SELECT COALESCE(MAX(id), 0) id FROM chat_messages WHERE chat_id = ?', chat.id).id;
      db.run('UPDATE chat_members SET last_read_id = MAX(last_read_id, ?) WHERE chat_id = ? AND user_id = ?', last, chat.id, me.id);
    },
    /** До какого id мои сообщения прочитал хоть кто-то из участников (две галочки, как в Telegram). */
    readUpTo: (meId, chatId) => db.get("SELECT COALESCE(MAX(last_read_id), 0) m FROM chat_members WHERE chat_id = ? AND user_id <> ? AND status = 'active'", chatId, meId).m,

    setTyping(me, chatId) {
      const { chat } = access(me, chatId);
      if (!typing.has(chat.id)) typing.set(chat.id, new Map());
      typing.get(chat.id).set(me.id, now());
    },
    /** Кто сейчас печатает (кроме меня): имена до трёх человек. */
    typingNames(meId, chatId) {
      const map = typing.get(chatId);
      if (!map) return [];
      const t = now();
      const ids = [];
      for (const [uid, at] of map) { if (t - at > TYPING_MS) map.delete(uid); else if (uid !== meId) ids.push(uid); }
      return ids.slice(0, 3).map((id) => nameOf(db.get('SELECT username, display_name FROM users WHERE id = ?', id)));
    },
    memberCount: activeCount,
    onlineCount: (chatId) => db.all(`SELECT u.last_seen_at, u.hide_online FROM chat_members cm JOIN users u ON u.id = cm.user_id WHERE cm.chat_id = ? AND cm.status = 'active'`, chatId).filter(online).length,
  };
  return api;
}
