import { Router } from 'express';
import { requireUser } from '../middleware/auth.js';
import { notFound } from '../lib/util.js';

/** Публичный JSON API (только чтение) + /me для авторизованных. Для партнёров, ботов и мобильного клиента. */
export function apiRoutes({ db, forum, chain, limits }) {
  const r = Router();
  r.use(limits.api);

  r.get('/stats', (req, res) => res.json({ ...forum.stats(), token: chain.publicInfo() }));
  r.get('/token', async (req, res) => res.json({ ...chain.publicInfo(), onchain: await chain.tokenStats(), unitsPerAbm: 1e8 }));
  r.get('/categories', (req, res) => res.json(forum.categories(req.user).filter((c) => !c.locked_for_me).map(({ id, slug, title, description, thread_count, post_count, min_abm }) => ({ id, slug, title, description, thread_count, post_count, min_abm }))));
  r.get('/threads', (req, res) => {
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const rows = forum.latestThreads(req.user, { limit }).rows.map((t) => ({
      id: t.id, title: t.title, url: `/forum/t/${t.id}/${t.slug}`, category: t.cat_slug, author: t.author, replies: t.reply_count, views: t.views, last_post_at: t.last_post_at, created_at: t.created_at,
    }));
    res.json(rows);
  });
  r.get('/users/:username', (req, res) => {
    const u = db.get('SELECT username, display_name, role, reputation, post_count, thread_count, created_at, wallet_address FROM users WHERE username = ?', req.params.username);
    if (!u) throw notFound('Пользователь не найден');
    res.json(u);
  });
  r.get('/me', requireUser, (req, res) => {
    const { id, username, email, role, balance, reputation, wallet_address, onchain_balance, totp_enabled } = req.user;
    res.json({ id, username, email, role, balance, reputation, wallet_address, onchain_balance, totp_enabled: !!totp_enabled });
  });
  return r;
}
