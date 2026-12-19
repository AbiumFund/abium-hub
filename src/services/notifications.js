import { now } from '../db/index.js';

export function createNotifications(db) {
  const hooks = []; // подписчики (Telegram-бот): получают каждое новое уведомление
  return {
    onPush(fn) { hooks.push(fn); },
    push(userId, { kind, actorId = null, threadId = null, postId = null, text, link = null }) {
      if (!userId || userId === actorId) return;
      const safe = typeof link === 'string' && /^\/(?!\/)[\w\-./?=&#%]*$/.test(link) ? link.slice(0, 200) : null; // только свои пути
      db.run('INSERT INTO notifications(user_id, kind, actor_id, thread_id, post_id, text, created_at, link) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        userId, kind, actorId, threadId, postId, text.slice(0, 300), now(), safe);
      for (const fn of hooks) { try { fn(userId, { kind, actorId, text: text.slice(0, 300), link: safe }); } catch { /* бот не должен ломать сайт */ } }
    },
    /** Всем активным админам и модераторам (DEV-28): новые жалобы и т.п. */
    pushStaff({ kind = 'system', actorId = null, text, link = null }) {
      for (const s of db.all("SELECT id FROM users WHERE role IN ('admin','moderator') AND status = 'active' AND is_system = 0")) this.push(s.id, { kind, actorId, text, link });
    },
    unreadCount: (userId) => db.get('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND read_at IS NULL', userId).c,
    list(userId, { limit = 30, offset = 0 } = {}) {
      const total = db.get('SELECT COUNT(*) c FROM notifications WHERE user_id = ?', userId).c;
      const rows = db.all(`SELECT n.*, u.username actor, u.avatar_hue actor_hue, u.avatar_file actor_avatar, u.is_official actor_official FROM notifications n
        LEFT JOIN users u ON u.id = n.actor_id WHERE n.user_id = ? ORDER BY n.id DESC LIMIT ? OFFSET ?`, userId, limit, offset);
      return { total, rows };
    },
    markAllRead: (userId) => db.run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), userId),
  };
}
