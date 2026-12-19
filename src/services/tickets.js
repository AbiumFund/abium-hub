// Тикеты разработки: доработки, баги, задачи. Создают разработчики, главные разработчики и администраторы;
// рассматривают и распределяют — главные разработчики и администраторы. Плюс отчётность для админ-панели.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { now } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { randomToken } from '../lib/crypto.js';
import { renderMarkdown } from '../lib/markdown.js';

/** Типы и области тикетов — справочники в базе (content: dict.ticket_types / dict.ticket_areas). */
export const TICKET_TYPES = [];
export const TICKET_PRIORITIES = [
  { key: 'critical', label: 'Критический', weight: 4, slaHours: 24, color: '#ff4d6d' },
  { key: 'high', label: 'Высокий', weight: 3, slaHours: 72, color: '#f59f6b' },
  { key: 'normal', label: 'Обычный', weight: 2, slaHours: 168, color: '#5b8cff' },
  { key: 'low', label: 'Низкий', weight: 1, slaHours: 336, color: '#8a94a8' },
];
export const TICKET_STATUSES = [
  { key: 'new', label: 'Новый', open: true, color: '#8fb0ff' },
  { key: 'accepted', label: 'Принят', open: true, color: '#4fd1c5' },
  { key: 'in_progress', label: 'В работе', open: true, color: '#f5c46b' },
  { key: 'review', label: 'На проверке', open: true, color: '#e07aff' },
  { key: 'resolved', label: 'Решён', open: false, color: '#4fd1a5' },
  { key: 'rejected', label: 'Отклонён', open: false, color: '#8a94a8' },
  { key: 'closed', label: 'Закрыт', open: false, color: '#6b7488' },
];
export const TICKET_AREAS = [];
const by = (list) => Object.fromEntries(list.map((x) => [x.key, x]));
export const TYPE = {};
export const PRIORITY = by(TICKET_PRIORITIES);
export const STATUS = by(TICKET_STATUSES);
export const AREA = {};
export function setTicketDictionaries(types, areas) {
  for (const [list, map, src] of [[TICKET_TYPES, TYPE, types], [TICKET_AREAS, AREA, areas]]) {
    if (!Array.isArray(src)) continue;
    list.splice(0, list.length, ...src);
    for (const k of Object.keys(map)) delete map[k];
    Object.assign(map, by(src));
  }
}
const OPEN_KEYS = TICKET_STATUSES.filter((s) => s.open).map((s) => s.key);
const OPEN_SQL = OPEN_KEYS.map((k) => `'${k}'`).join(',');
export const TICKET_FILE_RE = /^ticket-\d+-[\w-]+\.webp$/;
const IMG_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif']);
const DAY = 86400000;

/** Доступ к тикетам: разработчики (обычные и главные) и администраторы. */
export const canTickets = (u) => Boolean(u && (u.role === 'admin' || (u.role === 'moderator' && Number(u.dev_rank) >= 1)));
/** Рассматривать, назначать, менять приоритет и закрывать: главные разработчики и администраторы. */
export const canManageTickets = (u) => Boolean(u && (u.role === 'admin' || (u.role === 'moderator' && Number(u.dev_rank) === 2)));
export const ticketCode = (id) => `DEV-${id}`;

/** Какие переходы статуса доступны участнику для этого тикета. */
export function allowedStatuses(u, t) {
  // Закрытый тикет (решён, отклонён, закрыт) заморожен: статус больше не меняется.
  if (!STATUS[t.status]?.open) return [];
  if (canManageTickets(u)) {
    // Сначала — следующие шаги рабочего цикла, затем остальные.
    const flow = ['new', 'accepted', 'in_progress', 'review', 'resolved', 'rejected', 'closed'];
    const i = flow.indexOf(t.status);
    return [...flow.slice(i + 1), ...flow.slice(0, i)].filter((k) => k !== t.status);
  }
  if (!canTickets(u)) return [];
  // Разработчик двигает только назначенные ему тикеты по рабочему циклу.
  if (t.assignee_id !== u.id) return [];
  return { accepted: ['in_progress'], in_progress: ['review'], review: ['in_progress'], new: ['in_progress'] }[t.status] ?? [];
}

export function createTickets({ db, config, notifications, audit }) {
  const mediaDir = path.join(config?.dataDir ?? 'data', 'ticket-media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const SELECT = `SELECT t.*, a.username author, a.dev_rank author_dev_rank, a.role author_role, a.avatar_hue author_hue, a.avatar_file author_avatar, a.is_official author_official,
      s.username assignee, s.avatar_hue assignee_hue, s.avatar_file assignee_avatar, s.is_official assignee_official,
      (SELECT COUNT(*) FROM ticket_comments c WHERE c.ticket_id = t.id AND c.kind = 'comment') comment_count
    FROM tickets t JOIN users a ON a.id = t.author_id LEFT JOIN users s ON s.id = t.assignee_id`;

  /** Срок по SLA: due_at, если задан вручную, иначе от создания по приоритету. */
  const deadlineOf = (t) => t.due_at || t.created_at + (PRIORITY[t.priority]?.slaHours ?? 168) * 3600_000;
  function decorate(t) {
    if (!t) return t;
    const deadline = deadlineOf(t);
    const open = STATUS[t.status]?.open;
    const end = open ? now() : (t.resolved_at || t.closed_at || t.updated_at);
    return { ...t, code: ticketCode(t.id), deadline, open, overdue: Boolean(open && now() > deadline), breached: end > deadline, age: end - t.created_at };
  }

  const clean = (s, max) => String(s ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
  const pick = (map, key, def) => (Object.hasOwn(map, key) ? key : def);

  /** Участники, которым можно назначать тикеты. */
  const team = () => db.all(`SELECT id, username, display_name, role, dev_rank, avatar_hue, avatar_file, is_official FROM users
    WHERE status = 'active' AND (role = 'admin' OR (role = 'moderator' AND dev_rank >= 1)) ORDER BY dev_rank DESC, role, username`);

  function event(ticketId, userId, action, meta = {}) {
    db.run("INSERT INTO ticket_comments(ticket_id, user_id, kind, body, meta, created_at) VALUES (?, ?, 'event', '', ?, ?)", ticketId, userId, JSON.stringify({ action, ...meta }), now());
  }
  function touch(id) { db.run('UPDATE tickets SET updated_at = ? WHERE id = ?', now(), id); }
  function notify(userId, actor, t, text) {
    if (userId && userId !== actor.id) notifications.push(userId, { kind: 'ticket', actorId: actor.id, text: `${ticketCode(t.id)} «${t.title.slice(0, 60)}»: ${text}`, link: `/admin/tickets/${t.id}` });
  }

  /** Закрытый тикет заморожен: никаких правок, комментариев, вложений, назначений и смены статуса. */
  function assertOpen(t) {
    if (!STATUS[t.status]?.open) throw new HttpError(409, `Тикет ${ticketCode(t.id)} закрыт: изменять и комментировать его нельзя`);
  }

  function get(id) { return decorate(db.get(`${SELECT} WHERE t.id = ?`, Number(id))); }
  function load(u, id) {
    if (!canTickets(u)) throw new HttpError(403, 'Тикеты доступны разработчикам и администраторам');
    const t = get(id);
    if (!t) throw new HttpError(404, 'Тикет не найден');
    return t;
  }

  function create(u, d, { ip } = {}) {
    if (!canTickets(u)) throw new HttpError(403, 'Создавать тикеты могут разработчики и администраторы');
    const title = clean(d.title, 140);
    const body = clean(d.body, 20000);
    if (title.length < 5) throw new HttpError(400, 'Заголовок — минимум 5 символов');
    if (body.length < 10) throw new HttpError(400, 'Опишите задачу подробнее — минимум 10 символов');
    const type = pick(TYPE, d.type, 'task');
    const priority = pick(PRIORITY, d.priority, 'normal');
    const area = pick(AREA, d.area, 'other');
    const tags = [...new Set(String(d.tags ?? '').toLowerCase().split(/[,\s]+/).map((x) => x.replace(/[^a-zа-яё0-9-]/gi, '').slice(0, 24)).filter(Boolean))].slice(0, 8).join(',');
    const due = d.due ? Date.parse(`${d.due}T23:59:59+03:00`) : null;
    if (d.due && (!Number.isFinite(due) || due < now() - DAY)) throw new HttpError(400, 'Некорректный срок');
    let assigneeId = null;
    if (d.assignee && canManageTickets(u)) {
      assigneeId = Number(d.assignee);
      if (!team().some((m) => m.id === assigneeId)) throw new HttpError(400, 'Исполнителем может быть только разработчик или администратор');
    }
    const t = now();
    const id = Number(db.run(`INSERT INTO tickets(type, priority, status, area, title, body_md, body_html, tags, author_id, assignee_id, due_at, environment, created_at, updated_at)
      VALUES (?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, type, priority, area, title, body, renderMarkdown(body), tags, u.id, assigneeId, due, clean(d.environment, 300), t, t).lastInsertRowid);
    event(id, u.id, 'created', { priority, type });
    if (assigneeId) event(id, u.id, 'assigned', { to: assigneeId });
    audit.log('ticket.created', { actorId: u.id, targetType: 'ticket', targetId: id, ip, meta: { type, priority, area } });
    const tk = get(id);
    // Главным разработчикам и администраторам — о новом тикете (критические и проблемы безопасности — всегда).
    const managers = db.all("SELECT id FROM users WHERE status = 'active' AND (role = 'admin' OR (role = 'moderator' AND dev_rank = 2))");
    for (const m of managers) notify(m.id, u, tk, `новый тикет · ${TYPE[type].label.toLowerCase()} · приоритет ${PRIORITY[priority].label.toLowerCase()}`);
    if (assigneeId) notify(assigneeId, u, tk, 'назначен вам');
    return tk;
  }

  /** Проверить и пережать картинку в WebP. */
  async function processImage(buf) {
    if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'Файл пустой');
    if (buf.length > 10 * 1024 * 1024) throw new HttpError(413, 'Файл больше 10 МБ');
    let meta;
    try { meta = await sharp(buf, { limitInputPixels: 60e6 }).metadata(); } catch { throw new HttpError(400, 'Это не изображение или файл повреждён'); }
    if (!IMG_FORMATS.has(meta.format)) throw new HttpError(400, 'Поддерживаются JPG, PNG, WebP, GIF, AVIF');
    return sharp(buf, { limitInputPixels: 60e6, animated: false }).rotate()
      .resize(2400, 2400, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 86 }).toBuffer({ resolveWithObject: true });
  }
  const newFileName = (ticketId) => `ticket-${ticketId}-${randomToken(10).replace(/[^\w-]/g, '')}.webp`;
  const removeFile = (name) => { if (TICKET_FILE_RE.test(name)) fs.rm(path.join(mediaDir, name), { force: true }, () => {}); };

  async function attach(u, id, buf, { commentId = null } = {}) {
    const t = load(u, id);
    assertOpen(t);
    if (db.get('SELECT COUNT(*) c FROM ticket_attachments WHERE ticket_id = ?', t.id).c >= 30) throw new HttpError(400, 'К тикету можно приложить не больше 30 изображений');
    const { data, info } = await processImage(buf);
    const file = newFileName(t.id);
    fs.writeFileSync(path.join(mediaDir, file), data, { mode: 0o600 });
    db.run('INSERT INTO ticket_attachments(ticket_id, comment_id, user_id, file, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', t.id, commentId, u.id, file, info.width, info.height, now());
    touch(t.id);
    return file;
  }

  /** Вложение, которое участник может менять: своё, а главный разработчик и администратор — любое. */
  function ownAttachment(u, ticketId, attId) {
    const t = load(u, ticketId);
    assertOpen(t);
    const a = db.get('SELECT * FROM ticket_attachments WHERE id = ? AND ticket_id = ?', Number(attId), t.id);
    if (!a) throw new HttpError(404, 'Вложение не найдено');
    if (a.user_id !== u.id && !canManageTickets(u)) throw new HttpError(403, 'Изменять и удалять можно только свои вложения');
    return { t, a };
  }

  /** Заменить фото: новый файл на месте старого (порядок и автор сохраняются). */
  async function replaceAttachment(u, ticketId, attId, buf, { ip } = {}) {
    const { t, a } = ownAttachment(u, ticketId, attId);
    const { data, info } = await processImage(buf);
    const file = newFileName(t.id);
    fs.writeFileSync(path.join(mediaDir, file), data, { mode: 0o600 });
    db.run('UPDATE ticket_attachments SET file = ?, width = ?, height = ? WHERE id = ?', file, info.width, info.height, a.id);
    removeFile(a.file);
    event(t.id, u.id, 'attachment', { op: 'replaced' });
    audit.log('ticket.attachment_replaced', { actorId: u.id, targetType: 'ticket', targetId: t.id, ip, meta: { attachment: a.id } });
    touch(t.id);
    return file;
  }

  function removeAttachment(u, ticketId, attId, { ip } = {}) {
    const { t, a } = ownAttachment(u, ticketId, attId);
    db.run('DELETE FROM ticket_attachments WHERE id = ?', a.id);
    removeFile(a.file);
    event(t.id, u.id, 'attachment', { op: 'removed' });
    audit.log('ticket.attachment_removed', { actorId: u.id, targetType: 'ticket', targetId: t.id, ip, meta: { attachment: a.id } });
    touch(t.id);
  }
  const filePath = (name) => (TICKET_FILE_RE.test(name) ? path.join(mediaDir, name) : null);

  function comment(u, id, text, { internal = false } = {}) {
    const t = load(u, id);
    assertOpen(t);
    const body = clean(text, 10000);
    if (body.length < 2) throw new HttpError(400, 'Комментарий пустой');
    const cid = Number(db.run("INSERT INTO ticket_comments(ticket_id, user_id, kind, body, body_html, created_at) VALUES (?, ?, 'comment', ?, ?, ?)", t.id, u.id, body, renderMarkdown(body), now()).lastInsertRowid);
    if (!t.first_response_at && u.id !== t.author_id) db.run('UPDATE tickets SET first_response_at = ? WHERE id = ?', now(), t.id);
    touch(t.id);
    audit.log('ticket.commented', { actorId: u.id, targetType: 'ticket', targetId: t.id, meta: { comment: cid } });
    const watchers = new Set([t.author_id, t.assignee_id].filter(Boolean));
    for (const w of watchers) notify(w, u, t, `новый комментарий от @${u.username}`);
    return cid;
  }

  function setStatus(u, id, status, { resolution = '' } = {}, { ip } = {}) {
    const t = load(u, id);
    assertOpen(t);
    if (!Object.hasOwn(STATUS, status)) throw new HttpError(400, 'Неизвестный статус');
    if (!allowedStatuses(u, t).includes(status)) throw new HttpError(403, 'Этот переход статуса вам недоступен');
    const note = clean(resolution, 2000);
    if ((status === 'rejected' || status === 'resolved') && note.length < 3 && canManageTickets(u)) throw new HttpError(400, 'Укажите итог: что сделано или почему тикет отклонён');
    const ts = now();
    const closing = !STATUS[status].open;
    db.run(`UPDATE tickets SET status = ?, updated_at = ?, resolved_at = CASE WHEN ? = 'resolved' THEN ? WHEN ? = 1 THEN resolved_at ELSE NULL END,
      closed_at = CASE WHEN ? = 1 THEN ? ELSE NULL END, resolution = CASE WHEN ? <> '' THEN ? ELSE resolution END,
      first_response_at = COALESCE(first_response_at, CASE WHEN ? <> author_id THEN ? END) WHERE id = ?`,
    status, ts, status, ts, closing ? 1 : 0, closing ? 1 : 0, ts, note, note, u.id, ts, t.id);
    event(t.id, u.id, 'status', { from: t.status, to: status, note: note || undefined });
    audit.log('ticket.status', { actorId: u.id, targetType: 'ticket', targetId: t.id, ip, meta: { from: t.status, to: status } });
    notify(t.author_id, u, t, `статус: ${STATUS[status].label}${note ? ` — ${note.slice(0, 100)}` : ''}`);
    if (t.assignee_id !== t.author_id) notify(t.assignee_id, u, t, `статус: ${STATUS[status].label}`);
    return get(t.id);
  }

  function assign(u, id, assigneeId, { ip } = {}) {
    const t = load(u, id);
    assertOpen(t);
    const to = assigneeId ? Number(assigneeId) : null;
    const self = to === u.id && !t.assignee_id;
    if (!canManageTickets(u) && !self) throw new HttpError(403, 'Назначать исполнителей могут главные разработчики и администраторы');
    if (to && !team().some((m) => m.id === to)) throw new HttpError(400, 'Исполнителем может быть только разработчик или администратор');
    if (to === t.assignee_id) return t;
    db.run(`UPDATE tickets SET assignee_id = ?, updated_at = ?, status = CASE WHEN status = 'new' AND ? IS NOT NULL THEN 'accepted' ELSE status END,
      first_response_at = COALESCE(first_response_at, ?) WHERE id = ?`, to, now(), to, now(), t.id);
    event(t.id, u.id, 'assigned', { to, from: t.assignee_id });
    audit.log('ticket.assigned', { actorId: u.id, targetType: 'ticket', targetId: t.id, ip, meta: { to } });
    if (to) notify(to, u, t, self ? 'вы взяли тикет в работу' : 'назначен вам');
    return get(t.id);
  }

  function update(u, id, d, { ip } = {}) {
    const t = load(u, id);
    assertOpen(t);
    const manage = canManageTickets(u);
    const own = t.author_id === u.id && t.status === 'new';
    if (!manage && !own) throw new HttpError(403, 'Изменять тикет могут главные разработчики, администраторы или автор, пока тикет новый');
    const changes = {};
    if (d.title !== undefined) { const v = clean(d.title, 140); if (v.length < 5) throw new HttpError(400, 'Заголовок — минимум 5 символов'); if (v !== t.title) changes.title = v; }
    if (d.body !== undefined) { const v = clean(d.body, 20000); if (v.length < 10) throw new HttpError(400, 'Описание слишком короткое'); if (v !== t.body_md) { changes.body_md = v; changes.body_html = renderMarkdown(v); } }
    if (d.type !== undefined && Object.hasOwn(TYPE, d.type) && d.type !== t.type) changes.type = d.type;
    if (d.area !== undefined && Object.hasOwn(AREA, d.area) && d.area !== t.area) changes.area = d.area;
    if (manage && d.priority !== undefined && Object.hasOwn(PRIORITY, d.priority) && d.priority !== t.priority) changes.priority = d.priority;
    if (manage && d.due !== undefined) {
      const due = d.due ? Date.parse(`${d.due}T23:59:59+03:00`) : null;
      if (d.due && !Number.isFinite(due)) throw new HttpError(400, 'Некорректный срок');
      if (due !== t.due_at) changes.due_at = due;
    }
    if (d.tags !== undefined) changes.tags = [...new Set(String(d.tags).toLowerCase().split(/[,\s]+/).map((x) => x.replace(/[^a-zа-яё0-9-]/gi, '').slice(0, 24)).filter(Boolean))].slice(0, 8).join(',');
    if (changes.tags === t.tags) delete changes.tags;
    const keys = Object.keys(changes);
    if (!keys.length) return t;
    db.run(`UPDATE tickets SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map((k) => changes[k]), now(), t.id);
    const visible = keys.filter((k) => k !== 'body_html');
    event(t.id, u.id, 'edited', { fields: visible, priority: changes.priority ? { from: t.priority, to: changes.priority } : undefined });
    audit.log('ticket.edited', { actorId: u.id, targetType: 'ticket', targetId: t.id, ip, meta: { fields: visible } });
    if (changes.priority) notify(t.assignee_id, u, t, `приоритет: ${PRIORITY[changes.priority].label}`);
    return get(t.id);
  }

  function thread(id) {
    const items = db.all(`SELECT c.*, u.username, u.display_name, u.avatar_hue, u.avatar_file, u.is_official, u.role, u.dev_rank FROM ticket_comments c JOIN users u ON u.id = c.user_id
      WHERE c.ticket_id = ? ORDER BY c.id`, id).map((c) => ({ ...c, meta: c.meta ? JSON.parse(c.meta) : {} }));
    const names = new Map(db.all('SELECT id, username FROM users WHERE id IN (SELECT user_id FROM ticket_comments WHERE ticket_id = ?) OR id IN (SELECT assignee_id FROM tickets WHERE id = ?)', id, id).map((x) => [x.id, x.username]));
    for (const it of items) for (const k of ['to', 'from']) if (it.meta[k] && !names.has(it.meta[k])) names.set(it.meta[k], db.get('SELECT username FROM users WHERE id = ?', it.meta[k])?.username ?? '—');
    return { items, names };
  }
  const attachments = (id) => db.all('SELECT a.*, u.username FROM ticket_attachments a JOIN users u ON u.id = a.user_id WHERE a.ticket_id = ? ORDER BY a.id', id);

  /** Список с фильтрами. */
  function list(u, f = {}, { limit = 50, offset = 0 } = {}) {
    const where = []; const p = [];
    if (f.status === 'open') where.push(`t.status IN (${OPEN_SQL})`);
    else if (f.status === 'closed') where.push(`t.status NOT IN (${OPEN_SQL})`);
    else if (f.status && Object.hasOwn(STATUS, f.status)) { where.push('t.status = ?'); p.push(f.status); }
    for (const [k, map] of [['priority', PRIORITY], ['type', TYPE], ['area', AREA]]) if (f[k] && Object.hasOwn(map, f[k])) { where.push(`t.${k} = ?`); p.push(f[k]); }
    if (f.assignee === 'me') { where.push('t.assignee_id = ?'); p.push(u.id); }
    else if (f.assignee === 'none') where.push('t.assignee_id IS NULL');
    else if (Number(f.assignee)) { where.push('t.assignee_id = ?'); p.push(Number(f.assignee)); }
    if (f.author === 'me') { where.push('t.author_id = ?'); p.push(u.id); }
    if (f.overdue) { where.push(`t.status IN (${OPEN_SQL}) AND COALESCE(t.due_at, t.created_at + CASE t.priority WHEN 'critical' THEN 86400000 WHEN 'high' THEN 259200000 WHEN 'low' THEN 1209600000 ELSE 604800000 END) < ?`); p.push(now()); }
    if (f.q) {
      const q = String(f.q).trim().slice(0, 80);
      const m = q.match(/^(?:dev-)?(\d+)$/i);
      if (m) { where.push('t.id = ?'); p.push(Number(m[1])); }
      else { where.push("(t.title LIKE ? ESCAPE '\\' OR t.body_md LIKE ? ESCAPE '\\' OR t.tags LIKE ? ESCAPE '\\')"); const l = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`; p.push(l, l, l); }
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const sort = {
      priority: "CASE t.priority WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END DESC, t.id DESC",
      updated: 't.updated_at DESC', created: 't.id DESC', old: 't.id ASC',
      due: "COALESCE(t.due_at, t.created_at + CASE t.priority WHEN 'critical' THEN 86400000 WHEN 'high' THEN 259200000 WHEN 'low' THEN 1209600000 ELSE 604800000 END) ASC",
    }[f.sort] ?? "CASE t.priority WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END DESC, t.updated_at DESC";
    const total = db.get(`SELECT COUNT(*) c FROM tickets t ${w}`, ...p).c;
    const rows = db.all(`${SELECT} ${w} ORDER BY ${sort} LIMIT ? OFFSET ?`, ...p, limit, offset).map(decorate);
    return { total, rows };
  }

  /** Короткая сводка для навигации и главной админки. */
  function summary(u) {
    const r = db.get(`SELECT
      (SELECT COUNT(*) FROM tickets WHERE status IN (${OPEN_SQL})) open,
      (SELECT COUNT(*) FROM tickets WHERE status = 'new') fresh,
      (SELECT COUNT(*) FROM tickets WHERE status IN (${OPEN_SQL}) AND assignee_id = ?) mine,
      (SELECT COUNT(*) FROM tickets WHERE status IN (${OPEN_SQL}) AND priority = 'critical') critical`, u?.id ?? 0);
    r.overdue = list(u, { overdue: true }, { limit: 1 }).total;
    return r;
  }

  /**
   * Отчёт за период (в днях): распределения, динамика, время реакции и решения, SLA, нагрузка команды.
   */
  function report({ days = 30 } = {}) {
    const span = Math.max(1, Math.min(365, Number(days) || 30));
    const from = now() - span * DAY;
    const count = (sql, ...p) => db.get(sql, ...p).c;
    const all = db.all('SELECT * FROM tickets').map(decorate);
    const inPeriod = all.filter((t) => t.created_at >= from);
    const resolvedInPeriod = all.filter((t) => t.resolved_at && t.resolved_at >= from);
    const closedInPeriod = all.filter((t) => t.closed_at && t.closed_at >= from);
    const open = all.filter((t) => t.open);
    const avg = (xs) => (xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
    const median = (xs) => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y); const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2); };
    const resolveTimes = resolvedInPeriod.map((t) => t.resolved_at - t.created_at);
    const responseTimes = inPeriod.filter((t) => t.first_response_at).map((t) => t.first_response_at - t.created_at);
    const finished = closedInPeriod.filter((t) => t.status === 'resolved');
    const slaMet = finished.filter((t) => !t.breached).length;

    const dist = (list, keyList, field) => keyList.map((k) => ({ ...k, total: list.filter((t) => t[field] === k.key).length, open: list.filter((t) => t[field] === k.key && t.open).length }));

    // Динамика по дням: создано / решено / открыто на конец дня
    const daysArr = [];
    for (let i = span - 1; i >= 0; i--) {
      const end = new Date(now() - i * DAY); end.setHours(23, 59, 59, 999);
      const start = end.getTime() - DAY + 1;
      daysArr.push({
        d: new Date(start).toISOString().slice(0, 10),
        created: all.filter((t) => t.created_at >= start && t.created_at <= end.getTime()).length,
        resolved: all.filter((t) => t.closed_at && t.closed_at >= start && t.closed_at <= end.getTime()).length,
        backlog: all.filter((t) => t.created_at <= end.getTime() && (!t.closed_at || t.closed_at > end.getTime())).length,
      });
    }

    const people = team().map((m) => {
      const assigned = all.filter((t) => t.assignee_id === m.id);
      const done = assigned.filter((t) => t.status === 'resolved' && t.resolved_at >= from);
      return {
        ...m,
        open: assigned.filter((t) => t.open).length,
        inProgress: assigned.filter((t) => t.status === 'in_progress').length,
        review: assigned.filter((t) => t.status === 'review').length,
        overdue: assigned.filter((t) => t.overdue).length,
        resolved: done.length,
        avgResolve: avg(done.map((t) => t.resolved_at - t.created_at)),
        created: all.filter((t) => t.author_id === m.id && t.created_at >= from).length,
        comments: count("SELECT COUNT(*) c FROM ticket_comments WHERE user_id = ? AND kind = 'comment' AND created_at >= ?", m.id, from),
      };
    });

    const slaByPriority = TICKET_PRIORITIES.map((pr) => {
      const fin = finished.filter((t) => t.priority === pr.key);
      return { ...pr, finished: fin.length, met: fin.filter((t) => !t.breached).length, openOverdue: open.filter((t) => t.priority === pr.key && t.overdue).length, avgResolve: avg(fin.map((t) => t.resolved_at - t.created_at)) };
    });

    const ages = [
      { label: 'до 1 дня', max: DAY }, { label: '1–3 дня', max: 3 * DAY }, { label: '3–7 дней', max: 7 * DAY },
      { label: '1–2 недели', max: 14 * DAY }, { label: '2–4 недели', max: 28 * DAY }, { label: 'больше месяца', max: Infinity },
    ].map((b, i, arr) => ({ ...b, count: open.filter((t) => t.age < b.max && t.age >= (i ? arr[i - 1].max : 0)).length }));

    return {
      days: span, from,
      totals: {
        all: all.length, open: open.length, created: inPeriod.length, resolved: resolvedInPeriod.length,
        rejected: closedInPeriod.filter((t) => t.status === 'rejected').length,
        overdue: open.filter((t) => t.overdue).length, unassigned: open.filter((t) => !t.assignee_id).length,
        critical: open.filter((t) => t.priority === 'critical').length,
        avgResolve: avg(resolveTimes), medianResolve: median(resolveTimes),
        avgResponse: avg(responseTimes), medianResponse: median(responseTimes),
        slaRate: finished.length ? Math.round((slaMet / finished.length) * 100) : null,
        reopened: count("SELECT COUNT(DISTINCT ticket_id) c FROM ticket_comments WHERE kind = 'event' AND meta LIKE '%\"action\":\"status\"%' AND meta LIKE '%\"from\":\"resolved\"%' AND created_at >= ?", from),
        flow: inPeriod.length ? Math.round((closedInPeriod.length / inPeriod.length) * 100) : null,
      },
      byStatus: TICKET_STATUSES.map((s) => ({ ...s, count: all.filter((t) => t.status === s.key).length })),
      byType: dist(all, TICKET_TYPES, 'type'),
      byPriority: dist(all, TICKET_PRIORITIES, 'priority'),
      byArea: dist(all, TICKET_AREAS, 'area').filter((a) => a.total).sort((a, b) => b.open - a.open || b.total - a.total),
      daily: daysArr, people, slaByPriority, ages,
      oldest: open.sort((a, b) => a.created_at - b.created_at).slice(0, 8).map((t) => ({ ...t, ...get(t.id) })),
      overdueList: open.filter((t) => t.overdue).sort((a, b) => a.deadline - b.deadline).slice(0, 10).map((t) => get(t.id)),
    };
  }

  /** CSV для выгрузки (Excel откроет с BOM, разделитель — точка с запятой). */
  function csv(u, f = {}) {
    const { rows } = list(u, f, { limit: 5000 });
    const iso = (ts) => (ts ? new Date(ts).toISOString().replace('T', ' ').slice(0, 16) : '');
    const hrs = (ms) => (ms ? (ms / 3600_000).toFixed(1) : '');
    const head = ['Код', 'Заголовок', 'Тип', 'Приоритет', 'Статус', 'Область', 'Теги', 'Автор', 'Исполнитель', 'Создан', 'Обновлён', 'Первая реакция, ч', 'Решён', 'Время решения, ч', 'Срок', 'Просрочен', 'Комментариев', 'Итог'];
    const cell = (v) => { const s = String(v ?? ''); const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[;"\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
    const lines = rows.map((t) => [t.code, t.title, TYPE[t.type]?.label, PRIORITY[t.priority]?.label, STATUS[t.status]?.label, AREA[t.area]?.label, t.tags, t.author, t.assignee ?? '',
      iso(t.created_at), iso(t.updated_at), t.first_response_at ? hrs(t.first_response_at - t.created_at) : '', iso(t.resolved_at), t.resolved_at ? hrs(t.resolved_at - t.created_at) : '',
      iso(t.deadline), t.breached ? 'да' : 'нет', t.comment_count, t.resolution ?? ''].map(cell).join(';'));
    return `﻿${[head.join(';'), ...lines].join('\r\n')}\r\n`;
  }

  return { create, attach, replaceAttachment, removeAttachment, filePath, comment, setStatus, assign, update, get, load, thread, attachments, list, summary, report, csv, team, deadlineOf };
}
