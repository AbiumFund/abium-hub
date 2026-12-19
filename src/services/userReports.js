// Жалобы на участников из публичного профиля: категория, описание и необязательное фото-доказательство.
// Фото перекодируется в WebP (без EXIF и скрытых данных) и хранится в data/report-media — его видит только команда.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { now } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { randomToken } from '../lib/crypto.js';

/** Причины жалоб — справочник в базе (content: dict.report_categories), заполняется при старте. */
export const REPORT_CATEGORIES = [];
export function setReportCategories(list) { if (Array.isArray(list)) REPORT_CATEGORIES.splice(0, REPORT_CATEGORIES.length, ...list); }
/** Текст уведомления автору жалобы о решении команды. */
export function verdictText(what, status, comment) {
  const head = status === 'resolved'
    ? `✅ Ваша жалоба ${what} подтверждена — команда приняла меры. Спасибо!`
    : `❌ Ваша жалоба ${what} отклонена — нарушений не найдено.`;
  return comment ? `${head} Комментарий модератора: «${comment.slice(0, 180)}»` : head;
}
export const categoryLabel = (key) => REPORT_CATEGORIES.find((c) => c.key === key)?.label ?? key;

const MAX_BYTES = 8 * 1024 * 1024;
const FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif']);
const DAILY_LIMIT = 15;
const IMAGE_WINDOW_MS = 15 * 60_000;
export const FILE_RE = /^report-\d+-[\w-]+\.webp$/;

export function createUserReports({ db, config, audit, notifications }) {
  const dir = path.join(config.dataDir, 'report-media');
  fs.mkdirSync(dir, { recursive: true });

  /** Приложить к жалобе сообщения, которые участник прислал автору жалобы (чужие и свои — нельзя). */
  function attachMessages(reportId, reporter, target, ids) {
    let added = 0;
    for (const mid of ids) {
      const m = db.get('SELECT id, sender_id, body, created_at FROM direct_messages WHERE id = ? AND sender_id = ? AND recipient_id = ? AND deleted_at IS NULL', mid, target.id, reporter.id);
      if (!m) throw new HttpError(400, 'Можно пожаловаться только на сообщения, которые этот участник прислал вам');
      added += Number(db.run('INSERT OR IGNORE INTO user_report_messages(report_id, message_id, sender_id, body, sent_at) VALUES (?, ?, ?, ?, ?)',
        reportId, m.id, m.sender_id, m.body, m.created_at).changes);
    }
    return added;
  }

  /**
   * Создаёт жалобу. messageIds — выделенные в чате сообщения нарушителя (до 20).
   * Если жалоба на этого участника уже открыта, новые сообщения дописываются к ней.
   */
  function create(reporter, target, { category, reason, messageIds = [] }, { ip } = {}) {
    if (!target) throw new HttpError(404, 'Участник не найден');
    if (target.id === reporter.id) throw new HttpError(400, 'Нельзя пожаловаться на самого себя');
    const ids = [...new Set((Array.isArray(messageIds) ? messageIds : []).map((x) => Number.parseInt(x, 10)).filter((x) => Number.isSafeInteger(x) && x > 0))];
    if (ids.length > 20) throw new HttpError(400, 'Можно приложить не больше 20 сообщений');
    const cat = String(category ?? '');
    if (!REPORT_CATEGORIES.some((c) => c.key === cat)) throw new HttpError(400, 'Выберите причину жалобы');
    const text = String(reason ?? '').replace(/\r\n?/g, '\n').trim();
    if (text.length > 1000) throw new HttpError(400, 'Описание длиннее 1000 символов');
    if (cat === 'other' && text.length < 5 && !ids.length) throw new HttpError(400, 'Опишите, что случилось');
    return db.tx(() => {
      const open = db.get("SELECT * FROM user_reports WHERE reporter_id = ? AND target_id = ? AND status = 'open'", reporter.id, target.id);
      if (open) {
        if (!ids.length) throw new HttpError(409, 'Ваша жалоба на этого участника уже на рассмотрении');
        attachMessages(open.id, reporter, target, ids);
        if (text) db.run("UPDATE user_reports SET reason = TRIM(reason || char(10) || char(10) || ?) WHERE id = ?", text.slice(0, 1000), open.id);
        audit.log('user.report_extended', { actorId: reporter.id, targetType: 'user', targetId: target.id, ip, meta: { reportId: open.id, messages: ids.length } });
        return { id: open.id, merged: true };
      }
      const today = db.get('SELECT COUNT(*) c FROM user_reports WHERE reporter_id = ? AND created_at > ?', reporter.id, now() - 86400000).c;
      if (today >= DAILY_LIMIT) throw new HttpError(429, 'Слишком много жалоб за сутки. Попробуйте завтра.');
      const id = Number(db.run('INSERT INTO user_reports(reporter_id, target_id, category, reason, created_at) VALUES (?, ?, ?, ?, ?)',
        reporter.id, target.id, cat, text, now()).lastInsertRowid);
      if (ids.length) attachMessages(id, reporter, target, ids);
      audit.log('user.reported', { actorId: reporter.id, targetType: 'user', targetId: target.id, ip, meta: { reportId: id, category: cat, messages: ids.length } });
      notifications?.pushStaff?.({ kind: 'report', actorId: reporter.id, text: `🚩 Новая жалоба на @${target.username}: ${categoryLabel(cat)}`, link: '/admin/reports?kind=users' });
      return { id, merged: false };
    });
  }

  /** Прикрепить фото: только автор жалобы, один раз, в течение 15 минут после отправки. */
  async function attachImage(reporter, reportId, buf) {
    const rep = db.get('SELECT * FROM user_reports WHERE id = ? AND reporter_id = ?', reportId, reporter.id);
    if (!rep) throw new HttpError(404, 'Жалоба не найдена');
    if (rep.image_file) throw new HttpError(409, 'Фото уже прикреплено');
    if (now() - rep.created_at > IMAGE_WINDOW_MS) throw new HttpError(400, 'Время на прикрепление фото истекло');
    if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'Файл не получен');
    if (buf.length > MAX_BYTES) throw new HttpError(413, 'Файл больше 8 МБ');
    let meta;
    try { meta = await sharp(buf, { limitInputPixels: 50e6 }).metadata(); } catch { throw new HttpError(400, 'Это не изображение или файл повреждён'); }
    if (!FORMATS.has(meta.format)) throw new HttpError(400, 'Поддерживаются JPG, PNG, WebP, GIF, AVIF');
    const out = await sharp(buf, { limitInputPixels: 50e6, animated: false }).rotate()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    const name = `report-${rep.id}-${randomToken(9).replace(/[^\w-]/g, '')}.webp`;
    fs.writeFileSync(path.join(dir, name), out, { mode: 0o600 });
    db.run('UPDATE user_reports SET image_file = ? WHERE id = ?', name, rep.id);
    return name;
  }

  function list(status, { limit = 100 } = {}) {
    return db.all(`SELECT r.*, rp.username reporter, t.username target, t.display_name target_name, t.avatar_hue, t.avatar_file, t.is_official, t.status target_status,
        (SELECT COUNT(*) FROM user_reports x WHERE x.target_id = r.target_id) target_total,
        m.username resolver
      FROM user_reports r JOIN users rp ON rp.id = r.reporter_id JOIN users t ON t.id = r.target_id LEFT JOIN users m ON m.id = r.resolved_by
      WHERE r.status = ? ORDER BY r.id DESC LIMIT ?`, status, limit)
      .map((r) => ({ ...r, messages: db.all('SELECT * FROM user_report_messages WHERE report_id = ? ORDER BY message_id', r.id) }));
  }

  /** Закрыть жалобу. Автор жалобы получает уведомление с решением и комментарием команды. */
  function close(staff, id, action, { ip, comment = '' } = {}) {
    const rep = db.get('SELECT r.*, t.username target FROM user_reports r JOIN users t ON t.id = r.target_id WHERE r.id = ?', id);
    if (!rep) throw new HttpError(404, 'Жалоба не найдена');
    if (rep.status !== 'open') throw new HttpError(409, 'Жалоба уже рассмотрена');
    const status = action === 'dismiss' ? 'dismissed' : 'resolved';
    const note = String(comment ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 1000);
    db.run("UPDATE user_reports SET status = ?, resolved_by = ?, resolved_at = ?, admin_comment = ? WHERE id = ? AND status = 'open'", status, staff.id, now(), note || null, id);
    audit.log('mod.user_report_closed', { actorId: staff.id, targetType: 'user', targetId: rep.target_id, ip, meta: { reportId: id, action, comment: Boolean(note) } });
    notifications?.push(rep.reporter_id, { kind: 'report', actorId: null, text: verdictText(`на @${rep.target}`, status, note) });
    return rep;
  }

  /** Жалобы, которые отправил участник: на профили и на сообщения форума. */
  function mine(userId) {
    const users = db.all(`SELECT 'user' kind, r.id, r.category, r.reason, r.status, r.admin_comment, r.created_at, r.resolved_at, r.image_file,
        t.username target, (SELECT COUNT(*) FROM user_report_messages m WHERE m.report_id = r.id) msg_count
      FROM user_reports r JOIN users t ON t.id = r.target_id WHERE r.reporter_id = ?`, userId);
    const posts = db.all(`SELECT 'post' kind, r.id, r.reason, r.status, r.admin_comment, r.created_at, r.resolved_at, r.post_id,
        a.username target, th.title thread_title
      FROM reports r JOIN posts p ON p.id = r.post_id JOIN users a ON a.id = p.user_id JOIN threads th ON th.id = p.thread_id WHERE r.reporter_id = ?`, userId);
    return [...users, ...posts].sort((x, y) => y.created_at - x.created_at).slice(0, 200);
  }

  const openCount = () => db.get("SELECT COUNT(*) c FROM user_reports WHERE status = 'open'").c;
  const imagePath = (name) => (FILE_RE.test(name) ? path.join(dir, name) : null);

  return { create, attachImage, list, close, mine, openCount, imagePath, dir };
}
