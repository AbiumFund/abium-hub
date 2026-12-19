// Поддержка (DEV-24): обращения участников и ответы команды, в том числе жалобы на заказы ABM.
// Обращения про деньги (заказы, кошелёк) видят только администраторы — как и остальные денежные данные (DEV-21).
// Защита от злоупотреблений: лимит открытых обращений и новых в сутки, не больше 5 сообщений подряд без ответа
// команды, паузы между сообщениями, длина текста. Закрытое обращение изменить нельзя — можно создать новое.
import { now } from '../db/index.js';
import { HttpError } from '../lib/util.js';

export const SUPPORT_CATEGORIES = [
  { key: 'order', label: 'Заказ ABM: оплатил, но не пришли токены', money: true },
  { key: 'wallet', label: 'Кошелёк, вывод и переводы ABM', money: true },
  { key: 'account', label: 'Аккаунт, вход и 2FA' },
  { key: 'forum', label: 'Форум и сообщения' },
  { key: 'bug', label: 'Ошибка на сайте' },
  { key: 'other', label: 'Другое' },
];
export const supportCategoryLabel = (key) => SUPPORT_CATEGORIES.find((c) => c.key === key)?.label ?? key;
const MONEY = new Set(SUPPORT_CATEGORIES.filter((c) => c.money).map((c) => c.key));
export const SUPPORT_STATUS = { open: 'Ждёт ответа команды', answered: 'Команда ответила', closed: 'Закрыто' };

export const SUPPORT_LIMITS = { maxOpen: 3, perDay: 10, maxBody: 2000, maxSubject: 120, maxUnanswered: 5, gapMs: 10_000 };

export function createSupport({ db, notifications, audit, mailer, config }) {
  const isAdmin = (u) => u?.role === 'admin';
  const isStaff = (u) => u?.role === 'admin' || u?.role === 'moderator';
  /** Кто из команды может работать с обращением этой категории. */
  const staffCan = (u, cat) => isAdmin(u) || (u?.role === 'moderator' && !MONEY.has(cat));

  const text = (v, max, name) => {
    const s = String(v ?? '').replace(/\r\n?/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
    if (s.length > max) throw new HttpError(400, `${name} длиннее ${max} символов`);
    return s;
  };

  function myOrders(userId) {
    return db.all('SELECT id, abm, asset, amount, status, created_at FROM exchange_orders WHERE user_id = ? ORDER BY id DESC LIMIT 50', userId);
  }

  function notifyStaff(req, textMsg, actorId) {
    const roles = MONEY.has(req.category) ? "role = 'admin'" : "role IN ('admin','moderator')";
    for (const s of db.all(`SELECT id FROM users WHERE ${roles} AND is_system = 0 AND status = 'active'`)) {
      notifications.push(s.id, { kind: 'support_staff', actorId, text: textMsg, link: req.id ? `/admin/support/${req.id}` : '/admin/support' });
    }
  }

  function create(u, { category, subject, body, orderId }, { ip } = {}) {
    const cat = String(category ?? '');
    if (!SUPPORT_CATEGORIES.some((c) => c.key === cat)) throw new HttpError(400, 'Выберите тему обращения');
    const msg = text(body, SUPPORT_LIMITS.maxBody, 'Сообщение');
    if (msg.length < 10) throw new HttpError(400, 'Опишите проблему подробнее — хотя бы пару слов');
    let order = null;
    const oid = Number.parseInt(orderId, 10);
    if (cat === 'order') {
      if (!Number.isSafeInteger(oid) || oid <= 0) throw new HttpError(400, 'Выберите заказ, с которым проблема');
      order = db.get('SELECT * FROM exchange_orders WHERE id = ? AND user_id = ?', oid, u.id);
      if (!order) throw new HttpError(400, 'Это не ваш заказ');
    }
    let subj = text(subject, SUPPORT_LIMITS.maxSubject, 'Тема').replace(/\s+/g, ' ');
    if (!subj) subj = order ? `Заказ №${order.id}` : supportCategoryLabel(cat);
    return db.tx(() => {
      if (order) {
        const dup = db.get("SELECT id FROM support_requests WHERE order_id = ? AND status != 'closed'", order.id);
        if (dup) throw new HttpError(409, `По заказу №${order.id} уже есть открытое обращение #${dup.id} — напишите в него`);
      }
      const open = db.get("SELECT COUNT(*) c FROM support_requests WHERE user_id = ? AND status != 'closed'", u.id).c;
      if (open >= SUPPORT_LIMITS.maxOpen) throw new HttpError(429, `У вас уже ${open} открытых обращения — дождитесь ответа или закройте ненужные`);
      const day = db.get('SELECT COUNT(*) c FROM support_requests WHERE user_id = ? AND created_at > ?', u.id, now() - 86400000).c;
      if (day >= SUPPORT_LIMITS.perDay) throw new HttpError(429, 'Слишком много обращений за сутки — попробуйте завтра');
      const t = now();
      const id = Number(db.run(`INSERT INTO support_requests(user_id, category, subject, order_id, status, created_at, updated_at, last_user_at)
        VALUES (?, ?, ?, ?, 'open', ?, ?, ?)`, u.id, cat, subj, order?.id ?? null, t, t, t).lastInsertRowid);
      db.run('INSERT INTO support_messages(request_id, author_id, is_staff, body, created_at) VALUES (?, ?, 0, ?, ?)', id, u.id, msg, t);
      audit.log('support.create', { actorId: u.id, targetType: 'support', targetId: id, ip, meta: { category: cat, order: order?.id ?? null } });
      notifyStaff({ category: cat, id }, `🛟 Новое обращение #${id} от @${u.username}: ${subj}`, u.id);
      return id;
    });
  }

  function get(id) { return db.get('SELECT * FROM support_requests WHERE id = ?', id); }

  /** Обращение для участника (только своё) или для команды (по правам категории). */
  function view(u, id, { asStaff = false } = {}) {
    const r = db.get(`SELECT s.*, a.username, a.email, a.avatar_hue, a.avatar_file, a.display_name, a.is_official, c.username closed_by_name
      FROM support_requests s JOIN users a ON a.id = s.user_id LEFT JOIN users c ON c.id = s.closed_by WHERE s.id = ?`, id);
    if (!r) throw new HttpError(404, 'Обращение не найдено');
    if (asStaff ? !staffCan(u, r.category) : r.user_id !== u.id) throw new HttpError(404, 'Обращение не найдено');
    const messages = db.all(`SELECT m.*, a.username, a.display_name, a.avatar_hue, a.avatar_file, a.role, a.is_official FROM support_messages m
      JOIN users a ON a.id = m.author_id WHERE m.request_id = ? ORDER BY m.id`, id);
    const order = r.order_id ? db.get('SELECT * FROM exchange_orders WHERE id = ?', r.order_id) : null;
    if (!asStaff && r.user_unread) db.run('UPDATE support_requests SET user_unread = 0 WHERE id = ?', id);
    return { req: r, messages, order };
  }

  function reply(u, id, body, { asStaff = false, ip } = {}) {
    const r = get(id);
    if (!r || (asStaff ? !staffCan(u, r.category) : r.user_id !== u.id)) throw new HttpError(404, 'Обращение не найдено');
    if (r.status === 'closed') throw new HttpError(409, 'Обращение закрыто — его нельзя изменить. Создайте новое, если проблема осталась');
    const msg = text(body, SUPPORT_LIMITS.maxBody, 'Сообщение');
    if (!msg) throw new HttpError(400, 'Сообщение пустое');
    const t = now();
    if (!asStaff) {
      const last = db.all('SELECT is_staff, author_id, created_at FROM support_messages WHERE request_id = ? ORDER BY id DESC LIMIT ?', id, SUPPORT_LIMITS.maxUnanswered);
      if (last.length >= SUPPORT_LIMITS.maxUnanswered && last.every((m) => !m.is_staff)) throw new HttpError(429, 'Дождитесь ответа команды — уже несколько сообщений без ответа');
      if (last[0] && !last[0].is_staff && t - last[0].created_at < SUPPORT_LIMITS.gapMs) throw new HttpError(429, 'Не так быстро — подождите несколько секунд');
    }
    db.tx(() => {
      db.run('INSERT INTO support_messages(request_id, author_id, is_staff, body, created_at) VALUES (?, ?, ?, ?, ?)', id, u.id, asStaff ? 1 : 0, msg, t);
      if (asStaff) {
        db.run("UPDATE support_requests SET status = 'answered', user_unread = 1, updated_at = ?, last_staff_at = ?, assignee_id = COALESCE(assignee_id, ?) WHERE id = ?", t, t, u.id, id);
      } else {
        db.run("UPDATE support_requests SET status = 'open', updated_at = ?, last_user_at = ? WHERE id = ?", t, t, id);
      }
    });
    if (asStaff) {
      notifications.push(r.user_id, { kind: 'support', actorId: u.id, text: `🛟 Команда Abium ответила на обращение #${id}: «${msg.slice(0, 120)}»`, link: `/me/support/${id}` });
      const owner = db.get('SELECT email, username FROM users WHERE id = ?', r.user_id);
      if (owner?.email) {
        try {
          mailer.send({ to: owner.email, subject: `Ответ поддержки по обращению #${id} — Abium Hub`,
            text: `Здравствуйте, ${owner.username}!\n\nКоманда Abium ответила на ваше обращение «${r.subject}»:\n\n${msg}\n\nОтветить: ${config.siteUrl}/me/support/${id}\n\n— Abium Hub` });
        } catch { /* письмо не обязательно — уведомление на сайте уже есть */ }
      }
      audit.log('support.reply', { actorId: u.id, targetType: 'support', targetId: id, ip });
    } else if (r.status === 'answered') {
      const to = r.assignee_id ? [r.assignee_id] : [];
      if (to.length) for (const s of to) notifications.push(s, { kind: 'support_staff', actorId: u.id, text: `🛟 @${u.username} ответил(а) в обращении #${id}`, link: `/admin/support/${id}` });
      else notifyStaff(r, `🛟 @${u.username} ответил(а) в обращении #${id}`, u.id);
    }
  }

  function close(u, id, { asStaff = false, ip } = {}) {
    const r = get(id);
    if (!r || (asStaff ? !staffCan(u, r.category) : r.user_id !== u.id)) throw new HttpError(404, 'Обращение не найдено');
    if (r.status === 'closed') return;
    db.run("UPDATE support_requests SET status = 'closed', closed_at = ?, closed_by = ?, updated_at = ? WHERE id = ?", now(), u.id, now(), id);
    if (asStaff) notifications.push(r.user_id, { kind: 'support', actorId: u.id, text: `🛟 Обращение #${id} «${r.subject}» закрыто командой`, link: `/me/support/${id}` });
    audit.log('support.close', { actorId: u.id, targetType: 'support', targetId: id, ip, meta: { by: asStaff ? 'staff' : 'user' } });
  }

  function listMine(userId) {
    return db.all(`SELECT s.*, (SELECT COUNT(*) FROM support_messages m WHERE m.request_id = s.id) msg_count
      FROM support_requests s WHERE s.user_id = ? ORDER BY s.status = 'closed', s.updated_at DESC LIMIT 100`, userId);
  }

  function staffFilter(u) { return isAdmin(u) ? '1' : `s.category NOT IN (${[...MONEY].map((c) => `'${c}'`).join(',')})`; }

  function listStaff(u, status = 'open') {
    if (!isStaff(u)) return [];
    const st = ['open', 'answered', 'closed'].includes(status) ? status : 'open';
    return db.all(`SELECT s.*, a.username, a.avatar_hue, a.avatar_file, a.display_name, a.is_official, g.username assignee,
        (SELECT COUNT(*) FROM support_messages m WHERE m.request_id = s.id) msg_count,
        (SELECT body FROM support_messages m WHERE m.request_id = s.id ORDER BY m.id DESC LIMIT 1) last_body
      FROM support_requests s JOIN users a ON a.id = s.user_id LEFT JOIN users g ON g.id = s.assignee_id
      WHERE s.status = ? AND ${staffFilter(u)} ORDER BY ${st === 'open' ? 's.last_user_at ASC' : 's.updated_at DESC'} LIMIT 200`, st);
  }

  function staffCounts(u) {
    if (!isStaff(u)) return { open: 0, answered: 0, closed: 0 };
    const out = { open: 0, answered: 0, closed: 0 };
    for (const r of db.all(`SELECT status, COUNT(*) c FROM support_requests s WHERE ${staffFilter(u)} GROUP BY status`)) out[r.status] = r.c;
    return out;
  }

  const userUnread = (userId) => db.get('SELECT COUNT(*) c FROM support_requests WHERE user_id = ? AND user_unread = 1', userId).c;

  return { create, view, reply, close, listMine, listStaff, staffCounts, userUnread, myOrders, staffCan };
}
