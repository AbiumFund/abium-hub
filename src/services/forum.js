import { now } from '../db/index.js';
import { renderMarkdown, extractMentions, plainExcerpt } from '../lib/markdown.js';
import { HttpError, slugify, formatAbm, levelOf, canActOn } from '../lib/util.js';

export const THREADS_PER_PAGE = 25;
export const POSTS_PER_PAGE = 20;
const THREAD_COOLDOWN_MS = 30_000;
const POST_COOLDOWN_MS = 8_000;

const isStaff = (u) => u && (u.role === 'admin' || u.role === 'moderator');

export function createForum({ db, ledger, settings, notifications, audit, automod }) {
  /** Сколько ABM учитывается для доступа в закрытые разделы: внутренний баланс + баланс привязанного кошелька. */
  const holdings = (u) => (u ? u.balance + (u.onchain_balance ?? 0) : 0);

  function canView(cat, u) {
    if (!cat) return false;
    if (cat.is_hidden && !isStaff(u)) return false;
    if (cat.min_abm > 0 && !isStaff(u) && holdings(u) < cat.min_abm) return false;
    return true;
  }
  /** Хватает ли ABM, чтобы писать в раздел. Порог действует для всех, включая команду. */
  const hasEnough = (cat, u) => !cat?.min_abm || holdings(u) >= cat.min_abm;
  /** Писать (темы и ответы) можно, только если раздел виден и на балансе не меньше порога раздела. */
  function canWrite(cat, u) {
    return !!u && canView(cat, u) && hasEnough(cat, u);
  }
  function canPostThread(cat, u) {
    return canWrite(cat, u) && (!cat.staff_only || isStaff(u));
  }
  const notEnoughText = (cat) => `Писать в «${cat.title}» можно с балансом от ${formatAbm(cat.min_abm)} ABM`;

  function categories(u) {
    const rows = db.all(`SELECT c.*,
        (SELECT COUNT(*) FROM threads t WHERE t.category_id = c.id AND t.deleted = 0) thread_count,
        (SELECT COALESCE(SUM(t.reply_count + 1), 0) FROM threads t WHERE t.category_id = c.id AND t.deleted = 0) post_count
      FROM categories c ORDER BY c.position, c.id`);
    return rows.filter((c) => !c.is_hidden || isStaff(u)).map((c) => {
      const last = db.get(`SELECT t.id, t.slug, t.title, t.last_post_at, u.username, u.avatar_hue, u.avatar_file, u.is_official, u.dev_rank FROM threads t
        LEFT JOIN users u ON u.id = t.last_post_user_id WHERE t.category_id = ? AND t.deleted = 0 ORDER BY t.last_post_at DESC LIMIT 1`, c.id);
      return { ...c, last, locked_for_me: !canView(c, u) };
    });
  }

  const categoryBySlug = (slug) => db.get('SELECT * FROM categories WHERE slug = ?', slug);
  const categoryById = (id) => db.get('SELECT * FROM categories WHERE id = ?', id);

  const THREAD_SELECT = `SELECT t.*, u.username author, u.avatar_hue author_hue, u.avatar_file author_avatar, u.is_official author_official, u.dev_rank author_dev_rank, u.role author_role,
    lu.username last_user, lu.avatar_hue last_hue, c.slug cat_slug, c.title cat_title, c.color cat_color
    FROM threads t JOIN users u ON u.id = t.user_id LEFT JOIN users lu ON lu.id = t.last_post_user_id JOIN categories c ON c.id = t.category_id`;

  function threadsIn(catId, { offset = 0, limit = THREADS_PER_PAGE, sort = 'latest' } = {}) {
    const order = sort === 'top' ? 't.reply_count DESC, t.views DESC' : sort === 'new' ? 't.created_at DESC' : 't.last_post_at DESC';
    const total = db.get('SELECT COUNT(*) c FROM threads WHERE category_id = ? AND deleted = 0', catId).c;
    const rows = db.all(`${THREAD_SELECT} WHERE t.category_id = ? AND t.deleted = 0 ORDER BY t.pinned DESC, ${order} LIMIT ? OFFSET ?`, catId, limit, offset);
    return { total, rows };
  }

  /** Лента последних тем из разделов, видимых пользователю. */
  function latestThreads(u, { limit = 10, offset = 0, sort = 'latest' } = {}) {
    const visible = categories(u).filter((c) => !c.locked_for_me).map((c) => c.id);
    if (!visible.length) return { total: 0, rows: [] };
    const ph = visible.map(() => '?').join(',');
    const order = sort === 'top' ? '(t.reply_count * 3 + t.views) DESC' : sort === 'new' ? 't.created_at DESC' : 't.last_post_at DESC';
    const total = db.prepare(`SELECT COUNT(*) c FROM threads t WHERE t.deleted = 0 AND t.category_id IN (${ph})`).get(...visible).c;
    const rows = db.prepare(`${THREAD_SELECT} WHERE t.deleted = 0 AND t.category_id IN (${ph}) ORDER BY ${order} LIMIT ? OFFSET ?`).all(...visible, limit, offset);
    return { total, rows };
  }

  const threadById = (id) => db.get(`${THREAD_SELECT} WHERE t.id = ?`, id);

  function posts(threadId, viewer, { offset = 0, limit = POSTS_PER_PAGE } = {}) {
    const total = db.get('SELECT COUNT(*) c FROM posts WHERE thread_id = ?', threadId).c;
    const rows = db.all(`SELECT p.*, u.username, u.display_name, u.avatar_hue, u.avatar_file, u.level_override, u.custom_title, u.is_official, u.dev_rank, u.is_system, u.role, u.reputation, u.post_count, u.thread_count, u.last_seen_at, u.hide_online, u.created_at user_created_at,
        u.wallet_address, u.onchain_balance, u.status user_status,
        ${viewer ? '(SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = ?)' : '0'} liked
      FROM posts p JOIN users u ON u.id = p.user_id WHERE p.thread_id = ? ORDER BY p.id LIMIT ? OFFSET ?`,
    ...(viewer ? [viewer.id] : []), threadId, limit, offset);
    return { total, rows };
  }

  function cooldown(userId, ms, what) {
    const last = db.get('SELECT MAX(created_at) t FROM posts WHERE user_id = ?', userId).t;
    if (last && now() - last < ms) {
      throw new HttpError(429, `Не так быстро: подождите ${Math.ceil((ms - (now() - last)) / 1000)} с перед тем, как ${what}.`);
    }
  }

  function indexPost(postId, threadId, title, body) {
    db.run('DELETE FROM search_index WHERE post_id = ?', postId);
    db.run('INSERT INTO search_index(title, body, post_id, thread_id) VALUES (?, ?, ?, ?)', title, body, postId, threadId);
  }

  function notifyMentions(md, { actor, threadId, postId, title }) {
    for (const name of extractMentions(md)) {
      const target = db.get('SELECT id FROM users WHERE username = ?', name);
      if (target) notifications.push(target.id, { kind: 'mention', actorId: actor.id, threadId, postId, text: `@${actor.username} упомянул(а) вас в теме «${title}»` });
    }
  }

  /** Повышение уровня: уведомление, когда участник впервые достигает нового уровня. */
  function checkLevelUp(userId) {
    const u = db.get('SELECT id, post_count, thread_count, reputation, level_override, level_reached, is_system FROM users WHERE id = ?', userId);
    if (!u || u.is_system || u.level_override) return null;
    const lvl = levelOf(0, u);
    if (lvl.index <= (u.level_reached || 1)) return null;
    db.run('UPDATE users SET level_reached = ? WHERE id = ?', lvl.index, u.id);
    notifications.push(u.id, { kind: 'level', actorId: null, text: `Новый уровень: ${lvl.index} · ${lvl.title}! У вас ${lvl.xp} XP.${lvl.next ? ` До «${lvl.next.title}» — ${lvl.toNext} XP.` : ' Это максимальный уровень.'}` });
    audit.log('user.level_up', { actorId: u.id, targetType: 'user', targetId: u.id, meta: { level: lvl.index, xp: lvl.xp } });
    return lvl;
  }

  function createThread(u, { category, title, body, tags }) {
    automod.assertClean({ title: ['Заголовок', title], body: ['Текст', body], tags: ['Теги', tags] }, { actorId: u.id, where: 'thread' });
    const cat = categoryById(category);
    if (cat && canView(cat, u) && !hasEnough(cat, u)) throw new HttpError(403, notEnoughText(cat));
    if (!cat || !canPostThread(cat, u)) throw new HttpError(403, 'В этом разделе нельзя создавать темы');
    if (!isStaff(u)) cooldown(u.id, THREAD_COOLDOWN_MS, 'создать новую тему');
    const cleanTags = [...new Set(String(tags).toLowerCase().split(/[,\s]+/).map((t) => t.replace(/[^a-zа-яё0-9-]/gi, '').slice(0, 24)).filter(Boolean))].slice(0, 5).join(',');
    const t = now();
    const res = db.tx(() => {
      const r = db.run('INSERT INTO threads(category_id, user_id, title, slug, tags, last_post_at, last_post_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        cat.id, u.id, title, slugify(title), cleanTags, t, u.id, t);
      const threadId = Number(r.lastInsertRowid);
      const p = db.run('INSERT INTO posts(thread_id, user_id, body_md, body_html, is_first, created_at) VALUES (?, ?, ?, ?, 1, ?)', threadId, u.id, body, renderMarkdown(body), t);
      const postId = Number(p.lastInsertRowid);
      db.run('UPDATE users SET thread_count = thread_count + 1, post_count = post_count + 1 WHERE id = ?', u.id);
      indexPost(postId, threadId, title, body);
      return { threadId, postId };
    });
    notifyMentions(body, { actor: u, threadId: res.threadId, postId: res.postId, title });
    checkLevelUp(u.id);
    return threadById(res.threadId) && { ...res, slug: slugify(title) };
  }

  function reply(u, threadId, body) {
    automod.assertClean({ body: ['Текст', body] }, { actorId: u.id, where: 'reply' });
    const th = threadById(threadId);
    if (!th || th.deleted) throw new HttpError(404, 'Тема не найдена');
    const cat = categoryById(th.category_id);
    if (!canView(cat, u)) throw new HttpError(403, 'Нет доступа к разделу');
    if (!hasEnough(cat, u)) throw new HttpError(403, notEnoughText(cat));
    if (th.locked && !isStaff(u)) throw new HttpError(403, 'Тема закрыта для ответов');
    if (!isStaff(u)) cooldown(u.id, POST_COOLDOWN_MS, 'отправить следующее сообщение');
    const t = now();
    const res = db.tx(() => {
      const p = db.run('INSERT INTO posts(thread_id, user_id, body_md, body_html, created_at) VALUES (?, ?, ?, ?, ?)', threadId, u.id, body, renderMarkdown(body), t);
      const postId = Number(p.lastInsertRowid);
      db.run('UPDATE threads SET reply_count = reply_count + 1, last_post_at = ?, last_post_user_id = ? WHERE id = ?', t, u.id, threadId);
      db.run('UPDATE users SET post_count = post_count + 1 WHERE id = ?', u.id);
      indexPost(postId, threadId, th.title, body);
      return { postId };
    });
    notifications.push(th.user_id, { kind: 'reply', actorId: u.id, threadId, postId: res.postId, text: `@${u.username} ответил(а) в вашей теме «${th.title}»` });
    notifyMentions(body, { actor: u, threadId, postId: res.postId, title: th.title });
    checkLevelUp(u.id);
    const position = db.get('SELECT COUNT(*) c FROM posts WHERE thread_id = ? AND id <= ?', threadId, res.postId).c;
    return { ...res, page: Math.ceil(position / POSTS_PER_PAGE), thread: th };
  }

  const authorOf = (p) => ({ id: p.user_id, role: p.author_role, dev_rank: p.author_dev_rank });
  const postById = (id) => db.get(`SELECT p.*, t.title thread_title, t.slug thread_slug, t.category_id, t.locked thread_locked, u.username, u.role author_role, u.dev_rank author_dev_rank
    FROM posts p JOIN threads t ON t.id = p.thread_id JOIN users u ON u.id = p.user_id WHERE p.id = ?`, id);

  function editPost(u, postId, body, title) {
    automod.assertClean({ title: ['Заголовок', title], body: ['Текст', body] }, { actorId: u.id, where: 'edit' });
    const p = postById(postId);
    if (!p || p.deleted) throw new HttpError(404, 'Сообщение не найдено');
    const own = p.user_id === u.id;
    if (!own && !isStaff(u)) throw new HttpError(403, 'Можно редактировать только свои сообщения');
    if (own && !isStaff(u) && now() - p.created_at > 24 * 3600 * 1000) throw new HttpError(403, 'Редактировать можно в течение 24 часов');
    if (!own && !canActOn(u, authorOf(p))) throw new HttpError(403, 'Нельзя редактировать сообщения участника с равной или более высокой ролью');
    db.tx(() => {
      db.run('UPDATE posts SET body_md = ?, body_html = ?, edited_at = ? WHERE id = ?', body, renderMarkdown(body), now(), postId);
      if (p.is_first && title) db.run('UPDATE threads SET title = ?, slug = ? WHERE id = ?', title, slugify(title), p.thread_id);
      indexPost(postId, p.thread_id, title || p.thread_title, body);
    });
    return p;
  }

  function deletePost(u, postId, ip) {
    const p = postById(postId);
    if (!p || p.deleted) throw new HttpError(404, 'Сообщение не найдено');
    if (p.user_id !== u.id && !isStaff(u)) throw new HttpError(403, 'Недостаточно прав');
    if (p.user_id !== u.id && !canActOn(u, authorOf(p))) throw new HttpError(403, 'Нельзя удалять сообщения участника с равной или более высокой ролью');
    db.tx(() => {
      if (p.is_first) {
        db.run('UPDATE threads SET deleted = 1 WHERE id = ?', p.thread_id);
        db.run('DELETE FROM search_index WHERE thread_id = ?', p.thread_id);
      } else {
        db.run("UPDATE posts SET deleted = 1, body_html = '', body_md = '' WHERE id = ?", postId);
        db.run('DELETE FROM search_index WHERE post_id = ?', postId);
      }
    });
    if (p.user_id !== u.id) audit.log('mod.post_deleted', { actorId: u.id, targetType: 'post', targetId: postId, ip, meta: { thread: p.thread_id, author: p.username } });
    return p;
  }

  function toggleLike(u, postId) {
    const p = postById(postId);
    if (!p || p.deleted) throw new HttpError(404, 'Сообщение не найдено');
    if (p.user_id === u.id) throw new HttpError(400, 'Нельзя лайкнуть своё сообщение');
    const cat = categoryById(p.category_id);
    if (!canView(cat, u)) throw new HttpError(403, 'Нет доступа');
    return db.tx(() => {
      const had = db.get('SELECT 1 FROM post_likes WHERE post_id = ? AND user_id = ?', postId, u.id);
      if (had) {
        db.run('DELETE FROM post_likes WHERE post_id = ? AND user_id = ?', postId, u.id);
        db.run('UPDATE posts SET like_count = like_count - 1 WHERE id = ?', postId);
        db.run('UPDATE users SET reputation = reputation - 1 WHERE id = ?', p.user_id);
      } else {
        db.run('INSERT INTO post_likes(post_id, user_id, created_at) VALUES (?, ?, ?)', postId, u.id, now());
        db.run('UPDATE posts SET like_count = like_count + 1 WHERE id = ?', postId);
        db.run('UPDATE users SET reputation = reputation + 1 WHERE id = ?', p.user_id);
        notifications.push(p.user_id, { kind: 'like', actorId: u.id, threadId: p.thread_id, postId, text: `@${u.username} оценил(а) ваше сообщение в «${p.thread_title}»` });
      }
      const count = db.get('SELECT like_count FROM posts WHERE id = ?', postId).like_count;
      if (!had) checkLevelUp(p.user_id);
      return { liked: !had, count };
    });
  }

  function tip(u, postId, amount, ip) {
    if (!settings.get('tips_enabled')) throw new HttpError(403, 'Чаевые временно отключены');
    const p = postById(postId);
    if (!p || p.deleted) throw new HttpError(404, 'Сообщение не найдено');
    return db.tx(() => {
      const r = ledger.transfer(u.id, p.user_id, amount, { ref: `post:${postId}`, memo: `За сообщение в «${p.thread_title}»` });
      db.run('UPDATE posts SET tip_total = tip_total + ? WHERE id = ?', amount, postId);
      notifications.push(p.user_id, { kind: 'tip', actorId: u.id, threadId: p.thread_id, postId, text: `@${u.username} отправил(а) вам ${formatAbm(amount)} ABM за сообщение в «${p.thread_title}»` });
      audit.log('abm.tip', { actorId: u.id, targetType: 'user', targetId: p.user_id, ip, meta: { amount, post: postId } });
      return r;
    });
  }

  function report(u, postId, reason) {
    const p = postById(postId);
    if (!p || p.deleted) throw new HttpError(404, 'Сообщение не найдено');
    const added = db.run('INSERT OR IGNORE INTO reports(post_id, reporter_id, reason, created_at) VALUES (?, ?, ?, ?)', postId, u.id, reason, now()).changes;
    if (added) notifications.pushStaff({ kind: 'report', actorId: u.id, text: `🚩 Жалоба на сообщение #${postId} в «${String(p.thread_title ?? 'теме').slice(0, 60)}»`, link: '/admin/reports?kind=posts' });
  }

  function moderateThread(u, threadId, action, ip, extra = {}) {
    if (!isStaff(u)) throw new HttpError(403, 'Только для модераторов');
    const th = threadById(threadId);
    if (!th) throw new HttpError(404, 'Тема не найдена');
    if (['delete', 'restore', 'lock'].includes(action) && !canActOn(u, { id: th.user_id, role: th.author_role, dev_rank: th.author_dev_rank })) {
      throw new HttpError(403, 'Нельзя менять тему участника с равной или более высокой ролью');
    }
    const sql = {
      pin: 'UPDATE threads SET pinned = 1 - pinned WHERE id = ?',
      lock: 'UPDATE threads SET locked = 1 - locked WHERE id = ?',
      delete: 'UPDATE threads SET deleted = 1 WHERE id = ?',
      restore: 'UPDATE threads SET deleted = 0 WHERE id = ?',
    }[action];
    if (action === 'move') {
      const cat = categoryById(extra.category);
      if (!cat) throw new HttpError(400, 'Раздел не найден');
      db.run('UPDATE threads SET category_id = ? WHERE id = ?', cat.id, threadId);
    } else if (sql) db.run(sql, threadId);
    else throw new HttpError(400, 'Неизвестное действие');
    audit.log('mod.thread_updated', { actorId: u.id, targetType: 'thread', targetId: threadId, ip, meta: { action, ...extra } });
    return threadById(threadId);
  }

  function bumpViews(threadId) { db.run('UPDATE threads SET views = views + 1 WHERE id = ?', threadId); }

  function search(u, query, { limit = 20, offset = 0 } = {}) {
    const terms = String(query).toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu)?.slice(0, 8) ?? [];
    if (!terms.length) return { total: 0, rows: [] };
    const match = terms.map((t) => `"${t}"*`).join(' AND ');
    const visible = new Set(categories(u).filter((c) => !c.locked_for_me).map((c) => c.id));
    const hits = db.all(`SELECT s.post_id, s.thread_id, snippet(search_index, 1, '[[', ']]', '…', 18) snip, bm25(search_index) rank
      FROM search_index s WHERE search_index MATCH ? ORDER BY rank LIMIT 200`, match);
    const rows = [];
    for (const h of hits) {
      const th = threadById(h.thread_id);
      if (!th || th.deleted || !visible.has(th.category_id)) continue;
      rows.push({ ...h, thread: th });
    }
    return { total: rows.length, rows: rows.slice(offset, offset + limit) };
  }

  function userActivity(userId, viewer, limit = 10) {
    const visible = new Set(categories(viewer).filter((c) => !c.locked_for_me).map((c) => c.id));
    return db.all(`SELECT p.id, p.body_md, p.created_at, p.like_count, p.is_first, t.id thread_id, t.slug, t.title, t.category_id
      FROM posts p JOIN threads t ON t.id = p.thread_id WHERE p.user_id = ? AND p.deleted = 0 AND t.deleted = 0 ORDER BY p.id DESC LIMIT 60`, userId)
      .filter((r) => visible.has(r.category_id)).slice(0, limit).map((r) => ({ ...r, excerpt: plainExcerpt(r.body_md, 160) }));
  }

  function toggleBookmark(u, threadId) {
    const had = db.get('SELECT 1 FROM bookmarks WHERE user_id = ? AND thread_id = ?', u.id, threadId);
    if (had) db.run('DELETE FROM bookmarks WHERE user_id = ? AND thread_id = ?', u.id, threadId);
    else db.run('INSERT INTO bookmarks(user_id, thread_id, created_at) VALUES (?, ?, ?)', u.id, threadId, now());
    return !had;
  }
  const isBookmarked = (u, threadId) => !!(u && db.get('SELECT 1 FROM bookmarks WHERE user_id = ? AND thread_id = ?', u.id, threadId));
  const bookmarks = (u) => db.all(`${THREAD_SELECT} JOIN bookmarks b ON b.thread_id = t.id WHERE b.user_id = ? AND t.deleted = 0 ORDER BY b.created_at DESC`, u.id);

  function stats() {
    return db.get(`SELECT
      (SELECT COUNT(*) FROM users) users,
      (SELECT COUNT(*) FROM threads WHERE deleted = 0) threads,
      (SELECT COUNT(*) FROM posts WHERE deleted = 0) posts,
      (SELECT COUNT(*) FROM users WHERE last_seen_at > ?) online,
      (SELECT COALESCE(SUM(balance), 0) FROM users) circulating,
      (SELECT COALESCE(SUM(delta), 0) FROM ledger WHERE kind = 'weekly_reward') rewarded`, now() - 15 * 60 * 1000);
  }

  function leaderboard(by = 'reputation', limit = 50) {
    const col = { xp: '(thread_count * 15 + (post_count - thread_count) * 5 + reputation * 10)', reputation: 'reputation', posts: 'post_count', balance: 'balance' }[by] ?? 'reputation';
    return db.all(`SELECT id, username, display_name, avatar_hue, avatar_file, hide_balance, level_override, custom_title, is_official, dev_rank, is_system, role, reputation, post_count, thread_count, balance, wallet_address, onchain_balance, created_at, last_seen_at, hide_online
      FROM users WHERE status = 'active' AND is_system = 0${by === 'balance' ? ' AND hide_balance = 0' : ''} ORDER BY ${col} DESC, id LIMIT ?`, limit);
  }

  return {
    checkLevelUp,
    isStaff, holdings, canView, canWrite, hasEnough, canPostThread, categories, categoryBySlug, categoryById, threadsIn, latestThreads, threadById,
    posts, createThread, reply, postById, editPost, deletePost, toggleLike, tip, report, moderateThread, bumpViews, search,
    userActivity, toggleBookmark, isBookmarked, bookmarks, stats, leaderboard,
  };
}
