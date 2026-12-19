import { Router } from 'express';
import { z } from 'zod';
import { requireUser } from '../middleware/auth.js';
import { parse, threadSchema, postSchema } from '../lib/validate.js';
import { HttpError, notFound, forbidden, paginate, parseAbm, clientIp, formatAbm, levelOf } from '../lib/util.js';
import { THREADS_PER_PAGE, POSTS_PER_PAGE } from '../services/forum.js';
import { handleForm, wantsJson, intParam } from './helpers.js';

// Описание страницы для поисковиков и превью: начало первого сообщения без разметки.
const snippet = (md, title, cat) => {
  const text = String(md).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#>*_`~|-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (text || `${title} — обсуждение в разделе «${cat}» форума Abium`).slice(0, 160);
};

export function forumRoutes({ db, forum, limits, settings }) {
  const r = Router();

  r.get('/forum', (req, res) => {
    const sort = ['latest', 'new', 'top'].includes(req.query.sort) ? req.query.sort : 'latest';
    const total = forum.latestThreads(req.user, { limit: 1 }).total;
    const pg = paginate(total, req.query.page, THREADS_PER_PAGE);
    const feed = forum.latestThreads(req.user, { limit: pg.perPage, offset: pg.offset, sort }).rows;
    res.page('forum/index', { title: 'Форум', categories: forum.categories(req.user), feed, pg, sort, stats: forum.stats() });
  });

  r.get('/forum/c/:slug', (req, res) => {
    const cat = forum.categoryBySlug(req.params.slug);
    if (!cat || (cat.is_hidden && !forum.isStaff(req.user))) throw notFound('Раздел не найден');
    if (!forum.canView(cat, req.user)) {
      return res.status(403).page('forum/gated', { title: cat.title, cat, holdings: forum.holdings(req.user) });
    }
    const sort = ['latest', 'new', 'top'].includes(req.query.sort) ? req.query.sort : 'latest';
    const total = forum.threadsIn(cat.id, { limit: 1 }).total;
    const pg = paginate(total, req.query.page, THREADS_PER_PAGE);
    const threads = forum.threadsIn(cat.id, { offset: pg.offset, sort }).rows;
    res.page('forum/category', { title: cat.title, description: cat.description ? `${cat.title} — ${cat.description}`.slice(0, 160) : `Раздел «${cat.title}» форума сообщества Abium`, cat, threads, pg, sort, canPost: forum.canPostThread(cat, req.user), needAbm: !!req.user && !forum.hasEnough(cat, req.user) });
  });

  const newThreadData = (req) => ({
    title: 'Новая тема',
    categories: forum.categories(req.user).filter((c) => forum.canPostThread(c, req.user)),
  });

  r.get('/forum/new', requireUser, (req, res) => {
    const data = newThreadData(req);
    const pre = forum.categoryBySlug(String(req.query.c ?? ''));
    res.page('forum/new', { ...data, form: { category: pre?.id ?? '' }, fields: {} });
  });

  r.post('/forum/new', requireUser, limits.write, async (req, res) => {
    await handleForm('forum/new', () => newThreadData(req), async () => {
      const data = parse(threadSchema, req.body);
      const out = forum.createThread(req.user, data);
      res.redirect(`/forum/t/${out.threadId}/${out.slug}`);
    });
  });

  function draftOf(req, res, id) {
    if (!req.cookies.abm_draft) return '';
    res.clearCookie('abm_draft', { path: `/forum/t/${id}` });
    try { return Buffer.from(req.cookies.abm_draft, 'base64url').toString('utf8'); } catch { return ''; }
  }

  function loadThread(req) {
    const th = forum.threadById(intParam(req.params.id));
    if (!th || (th.deleted && !forum.isStaff(req.user))) throw notFound('Тема не найдена');
    const cat = forum.categoryById(th.category_id);
    if (!forum.canView(cat, req.user)) throw forbidden('Тема находится в закрытом разделе');
    return { th, cat };
  }

  r.get('/forum/t/:id{/:slug}', (req, res) => {
    const { th, cat } = loadThread(req);
    if (req.params.slug !== th.slug && !req.query.page) return res.redirect(301, `/forum/t/${th.id}/${th.slug}`);
    const total = db.get('SELECT COUNT(*) c FROM posts WHERE thread_id = ?', th.id).c;
    const pg = paginate(total, req.query.page, POSTS_PER_PAGE);
    const { rows } = forum.posts(th.id, req.user, { offset: pg.offset });
    const posts = rows.map((p) => ({ ...p, level: levelOf(p.reputation, p), holder: p.onchain_balance >= settings.get('holder_threshold') }));
    // Просмотры считаем не чаще раза в час на браузер.
    const seenKey = `abm_seen_${th.id}`;
    if (!req.cookies[seenKey]) { forum.bumpViews(th.id); res.cookie(seenKey, '1', { maxAge: 3600_000, httpOnly: true, sameSite: 'lax', path: `/forum/t/${th.id}` }); }
    const related = db.all('SELECT id, slug, title, reply_count FROM threads WHERE category_id = ? AND id != ? AND deleted = 0 ORDER BY last_post_at DESC LIMIT 5', th.category_id, th.id);
    res.page('forum/thread', {
      title: th.title, description: snippet(posts[0]?.body_md ?? '', th.title, cat.title), th, cat, posts, pg, related, bookmarked: forum.isBookmarked(req.user, th.id),
      canReply: forum.canWrite(cat, req.user) && (!th.locked || forum.isStaff(req.user)), needAbm: !!req.user && !forum.hasEnough(cat, req.user), allCategories: forum.isStaff(req.user) ? forum.categories(req.user) : [],
      fields: {}, form: { body: draftOf(req, res, th.id) },
    });
  });

  r.post('/forum/t/:id/reply', requireUser, limits.write, async (req, res) => {
    const { th } = loadThread(req);
    try {
      const { body } = parse(postSchema, req.body);
      const out = forum.reply(req.user, th.id, body);
      res.redirect(`/forum/t/${th.id}/${th.slug}?page=${out.page}#p${out.postId}`);
    } catch (err) {
      if ((err.status ?? 500) >= 500) throw err;
      res.flash('error', err.message);
      res.cookie('abm_draft', Buffer.from(String(req.body.body ?? '').slice(0, 3000)).toString('base64url'), { httpOnly: true, sameSite: 'lax', maxAge: 60_000, path: `/forum/t/${th.id}` });
      res.redirect(`/forum/t/${th.id}/${th.slug}#reply`);
    }
  });

  r.get('/forum/p/:id', (req, res) => {
    const p = forum.postById(intParam(req.params.id));
    if (!p) throw notFound();
    const pos = db.get('SELECT COUNT(*) c FROM posts WHERE thread_id = ? AND id <= ?', p.thread_id, p.id).c;
    res.redirect(`/forum/t/${p.thread_id}/${p.thread_slug}?page=${Math.ceil(pos / POSTS_PER_PAGE)}#p${p.id}`);
  });

  r.get('/forum/p/:id/edit', requireUser, (req, res) => {
    const p = forum.postById(intParam(req.params.id));
    if (!p || p.deleted) throw notFound();
    if (p.user_id !== req.user.id && !forum.isStaff(req.user)) throw forbidden();
    res.page('forum/edit', { title: 'Редактирование', p, form: { body: p.body_md, title: p.thread_title }, fields: {} });
  });

  r.post('/forum/p/:id/edit', requireUser, limits.write, async (req, res) => {
    const p = forum.postById(intParam(req.params.id));
    if (!p) throw notFound();
    await handleForm('forum/edit', { title: 'Редактирование', p }, async () => {
      const { body } = parse(postSchema, req.body);
      const title = p.is_first ? parse(z.object({ title: threadSchema.shape.title }), req.body).title : null;
      forum.editPost(req.user, p.id, body, title);
      res.redirect(`/forum/p/${p.id}`);
    });
  });

  r.post('/forum/p/:id/delete', requireUser, (req, res) => {
    const p = forum.deletePost(req.user, intParam(req.params.id), clientIp(req));
    res.flash('ok', p.is_first ? 'Тема удалена' : 'Сообщение удалено');
    res.redirect(p.is_first ? '/forum' : `/forum/t/${p.thread_id}/${p.thread_slug}`);
  });

  r.post('/forum/p/:id/like', requireUser, limits.write, (req, res) => {
    const out = forum.toggleLike(req.user, intParam(req.params.id));
    if (wantsJson(req)) return res.json(out);
    res.redirect(`/forum/p/${req.params.id}`);
  });

  r.post('/forum/p/:id/tip', requireUser, limits.write, (req, res) => {
    const amount = parseAbm(req.body.amount);
    if (!amount) throw new HttpError(400, 'Укажите сумму, например 1 или 0,5');
    const out = forum.tip(req.user, intParam(req.params.id), amount, clientIp(req));
    if (wantsJson(req)) return res.json({ ok: true, balance: out?.balance, balanceText: formatAbm(out?.balance ?? 0) });
    res.flash('ok', `Отправлено ${formatAbm(amount)} ABM`);
    res.redirect(`/forum/p/${req.params.id}`);
  });

  r.post('/forum/p/:id/report', requireUser, limits.write, (req, res) => {
    const reason = String(req.body.reason ?? '').trim().slice(0, 500);
    if (reason.length < 3) throw new HttpError(400, 'Опишите причину жалобы');
    forum.report(req.user, intParam(req.params.id), reason);
    if (wantsJson(req)) return res.json({ ok: true });
    res.flash('ok', 'Жалоба отправлена модераторам. Спасибо!');
    res.redirect(`/forum/p/${req.params.id}`);
  });

  r.post('/forum/t/:id/bookmark', requireUser, (req, res) => {
    const on = forum.toggleBookmark(req.user, intParam(req.params.id));
    if (wantsJson(req)) return res.json({ bookmarked: on });
    res.redirect(`/forum/t/${req.params.id}`);
  });

  r.post('/forum/t/:id/mod', requireUser, (req, res) => {
    const th = forum.moderateThread(req.user, intParam(req.params.id), String(req.body.action), clientIp(req), { category: intParam(req.body.category) || undefined });
    res.flash('ok', 'Готово');
    res.redirect(th.deleted ? '/forum' : `/forum/t/${th.id}/${th.slug}`);
  });

  // Превью markdown для редактора
  r.post('/forum/preview', requireUser, limits.api, async (req, res) => {
    const { renderMarkdown } = await import('../lib/markdown.js');
    res.json({ html: renderMarkdown(String(req.body.body ?? '').slice(0, 30000)) });
  });

  return r;
}
