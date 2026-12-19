import { Router } from 'express';
import { PUBLIC_USER_FIELDS } from '../services/users.js';
import { REPORT_CATEGORIES } from '../services/userReports.js';
import QRCode from 'qrcode';
import { clientIp } from '../lib/util.js';
import { notFound, paginate, levelOf, LEVELS, XP_RULES, xpBreakdown } from '../lib/util.js';

export function publicRoutes({ db, forum, friends, chain, native, settings, config, weeklyReward, content, wallet, limits }) {
  const r = Router();

  r.get('/', async (req, res) => {
    const stats = forum.stats();
    const latest = forum.latestThreads(req.user, { limit: 6 }).rows;
    const news = db.all(`SELECT t.id, t.slug, t.title, t.created_at, t.reply_count FROM threads t JOIN categories c ON c.id = t.category_id
      WHERE c.slug = 'news' AND t.deleted = 0 ORDER BY t.pinned DESC, t.created_at DESC LIMIT 3`);
    const top = forum.leaderboard('reputation', 5);
    res.page('home', { title: null, scene3d: true, bodyClass: 'page-home', stats, latest, news, top, categories: forum.categories(req.user).slice(0, 8) });
  });

  r.get('/token', async (req, res) => {
    const tokenStats = await chain.tokenStats();
    const stats = forum.stats();
    res.page('token', { title: 'Токен ABM', scene3d: 'coin', tokenStats, stats, draws: weeklyReward.recent(4) });
  });

  r.get('/network', async (req, res) => {
    if (!chain.native) return res.page('network-off', { title: 'Сеть Abium' });
    const q = String(req.query.q ?? '').trim();
    if (/^0x[0-9a-fA-F]{64}$/.test(q)) return res.redirect((await chain.rpc('eth_getTransactionByHash', [q]).catch(() => null)) ? `/network/tx/${q}` : `/network/block/${q}`);
    if (/^0x[0-9a-fA-F]{40}$/.test(q)) return res.redirect(`/network/address/${q}`);
    if (/^\d+$/.test(q)) return res.redirect(`/network/block/${q}`);
    res.page('network', { title: 'Сеть Abium — обозреватель', info: chain.publicInfo(), contracts: Object.values(chain.deployments.contracts).map(({ label, address }) => ({ label, address })), rpcUrl: `${config.siteUrl}/rpc` });
  });
  r.get('/api/network/live', async (req, res) => {
    if (!chain.native) return res.status(503).json({ error: 'Сеть не подключена' });
    try {
      const [status, blocks, txs] = await Promise.all([chain.rpc('abium_status'), chain.rpc('abium_recentBlocks', [12]), chain.rpc('abium_recentTxs', [12])]);
      const vault = await chain.rpc('eth_getBalance', [chain.deployments.contracts.vault.address, 'latest']);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ status, blocks, txs, vault, labels: chain.labels });
    } catch (e) { res.status(503).json({ error: e.message }); }
  });
  r.get('/network/block/:id', async (req, res) => {
    const id = req.params.id;
    const b = /^0x[0-9a-fA-F]{64}$/.test(id) ? await chain.rpc('eth_getBlockByHash', [id, false]) : /^\d+$/.test(id) ? await chain.rpc('eth_getBlockByNumber', [`0x${Number(id).toString(16)}`, false]) : null;
    if (!b) throw notFound('Блок не найден');
    const txs = await chain.rpc('abium_blockTxs', [Number(b.number)]);
    res.page('network-block', { title: `Блок #${Number(b.number)}`, b, txs, labels: chain.labels });
  });
  r.get('/network/tx/:hash', async (req, res) => {
    if (!/^0x[0-9a-fA-F]{64}$/.test(req.params.hash)) throw notFound('Транзакция не найдена');
    const [tx, rc] = await Promise.all([chain.rpc('eth_getTransactionByHash', [req.params.hash]), chain.rpc('eth_getTransactionReceipt', [req.params.hash])]);
    if (!tx) throw notFound('Транзакция не найдена');
    res.page('network-tx', { title: 'Транзакция', tx, rc, labels: chain.labels, head: Number(await chain.rpc('eth_blockNumber')) });
  });
  r.get('/network/address/:addr', async (req, res) => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(req.params.addr)) throw notFound('Адрес не найден');
    const page = Math.max(1, Number(req.query.page) || 1);
    const [info, txs] = await Promise.all([chain.rpc('abium_addressInfo', [req.params.addr]), chain.rpc('abium_addressTxs', [req.params.addr, 25, (page - 1) * 25])]);
    const owner = db.get('SELECT username FROM users WHERE lower(wallet_address) = ?', req.params.addr.toLowerCase());
    res.page('network-address', { title: 'Адрес', info, txs, page, labels: chain.labels, owner });
  });
  // QR-код для телефона: открывает страницу сети во встроенном браузере MetaMask.
  // С HTTPS — фирменная ссылка MetaMask (работает и с камерой iPhone), без HTTPS — прямой адрес страницы.
  let qrCache = null;
  r.get('/metamask-qr.svg', async (req, res) => {
    if (!qrCache) {
      const u = new URL('/network', config.siteUrl);
      const target = u.protocol === 'https:' ? `https://metamask.app.link/dapp/${u.host}${u.pathname}` : u.href;
      qrCache = await QRCode.toString(target, { type: 'svg', margin: 2, errorCorrectionLevel: 'M', color: { dark: '#0b1220', light: '#ffffff' } });
    }
    res.type('image/svg+xml').set('Cache-Control', 'public, max-age=3600').send(qrCache);
  });

  // Персональный QR вошедшего участника без кошелька: одноразовая ссылка на 10 минут.
  // Телефон открывает её во встроенном браузере MetaMask: сеть добавляется, кошелёк подписывает сообщение
  // и привязывается к аккаунту — входить на сайт с телефона не нужно.
  const qrTarget = (pathname) => {
    const u = new URL(pathname, config.siteUrl);
    return u.protocol === 'https:' ? `https://metamask.app.link/dapp/${u.host}${u.pathname}` : u.href;
  };
  r.get('/me/wallet/link-qr.svg', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user || req.user.wallet_address) return res.redirect('/metamask-qr.svg');
    const token = wallet.issueLinkToken(req.user);
    res.type('image/svg+xml').send(await QRCode.toString(qrTarget(`/w/${token}`), { type: 'svg', margin: 2, errorCorrectionLevel: 'M', color: { dark: '#0b1220', light: '#ffffff' } }));
  });
  const tokenOk = (t) => /^[\w-]{20,64}$/.test(t);
  r.get('/w/:token', (req, res) => {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
    let target = null, error = null;
    if (!tokenOk(req.params.token)) error = 'Ссылка неверная';
    else try { target = wallet.userForLinkToken(req.params.token); } catch (e) { error = e.message; }
    res.page('wallet-qr-link', { title: 'Привязка кошелька', target, error, token: req.params.token, robots: 'noindex' });
  });
  r.post('/w/:token/challenge', limits.write, (req, res) => {
    if (!tokenOk(req.params.token)) throw notFound();
    res.json(wallet.challengeByToken(req.params.token, String(req.body.address ?? '')));
  });
  r.post('/w/:token/link', limits.write, async (req, res) => {
    if (!tokenOk(req.params.token)) throw notFound();
    res.json({ ok: true, ...(await wallet.linkByToken(req.params.token, req.body.nonce, req.body.signature, clientIp(req))) });
  });

  // Публичный JSON-RPC сети Abium (для MetaMask и приложений): только безопасные методы.
  const RPC_ALLOW = new Set(['eth_chainId', 'net_version', 'web3_clientVersion', 'eth_blockNumber', 'eth_getBalance', 'eth_getTransactionCount', 'eth_getCode', 'eth_getStorageAt', 'eth_call', 'eth_estimateGas', 'eth_gasPrice', 'eth_maxPriorityFeePerGas', 'eth_feeHistory', 'eth_sendRawTransaction', 'eth_getTransactionByHash', 'eth_getTransactionReceipt', 'eth_getBlockByNumber', 'eth_getBlockByHash', 'eth_getLogs', 'eth_syncing', 'net_listening', 'eth_accounts', 'eth_blobBaseFee', 'eth_getBlockTransactionCountByNumber', 'abium_status']);
  // Адрес RPC, открытый в браузере, — показываем справку вместо «страница не найдена».
  r.get('/rpc', async (req, res) => {
    if (!req.accepts('html')) return res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Use POST with a JSON-RPC body' } });
    let height = null;
    if (chain.native) height = await chain.rpc('eth_blockNumber', []).then((h) => Number(h)).catch(() => null);
    res.page('rpc', { title: 'RPC сети Abium', description: 'Параметры подключения кошелька и приложений к сети Abium: URL RPC, Chain ID, символ ABM.', info: chain.publicInfo(), rpcUrl: `${config.siteUrl}/rpc`, height });
  });
  r.post('/rpc', async (req, res) => {
    if (!chain.native) return res.status(503).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Abium RPC offline' } });
    const one = async (q) => {
      if (!q || !RPC_ALLOW.has(q.method)) return { jsonrpc: '2.0', id: q?.id ?? null, error: { code: -32601, message: `method ${q?.method} not allowed` } };
      try { return { jsonrpc: '2.0', id: q.id ?? null, result: await chain.rpc(q.method, Array.isArray(q.params) ? q.params : []) }; } catch (e) { return { jsonrpc: '2.0', id: q.id ?? null, error: { code: e.error?.code ?? -32000, message: e.error?.message ?? e.shortMessage ?? e.message, data: e.error?.data } }; }
    };
    const body = req.body;
    res.json(Array.isArray(body) ? await Promise.all(body.slice(0, 50).map(one)) : await one(body));
  });

  // Правовые документы хранятся в базе; правки из админ-панели видны сразу.
  for (const { slug, path: p } of content.legal().list) {
    r.get(p, (req, res) => {
      const legal = content.legal(); const doc = legal.bySlug[slug];
      if (!doc) throw notFound('Документ не найден');
      res.page('legal', { title: doc.title, description: String(doc.lead).replace(/<[^>]+>/g, '').slice(0, 200), doc, legal });
    });
  }

  r.get('/levels', (req, res) => {
    const me = req.user ? levelOf(0, req.user) : null;
    res.page('levels', { title: 'Уровни и опыт', description: 'Как растёт уровень на Abium Hub: опыт за темы, ответы и полученные лайки.', levels: LEVELS, rules: XP_RULES, me, breakdown: req.user ? xpBreakdown(req.user) : null });
  });

  r.get('/leaderboard', (req, res) => {
    const by = ['xp', 'reputation', 'posts', 'balance'].includes(req.query.by) ? req.query.by : 'xp';
    res.page('leaderboard', { title: 'Рейтинг участников', rows: forum.leaderboard(by, 100), by });
  });

  r.get('/members', (req, res) => {
    const q = String(req.query.q ?? '').trim().slice(0, 40);
    const where = q ? 'WHERE username LIKE ? ESCAPE \'\\\' OR display_name LIKE ? ESCAPE \'\\\'' : '';
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const params = q ? [like, like] : [];
    const total = db.prepare(`SELECT COUNT(*) c FROM users ${where}`).get(...params).c;
    const pg = paginate(total, req.query.page, 40);
    const rows = db.prepare(`SELECT ${PUBLIC_USER_FIELDS} FROM users ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...params, pg.perPage, pg.offset);
    res.page('members', { title: 'Участники', rows, pg, q });
  });

  r.get('/u/:username', (req, res) => {
    const profile = db.get(`SELECT ${PUBLIC_USER_FIELDS}, balance FROM users WHERE username = ?`, req.params.username);
    if (!profile) throw notFound('Участник не найден');
    const activity = forum.userActivity(profile.id, req.user, 15);
    const level = levelOf(profile.reputation, profile);
    const likesGiven = db.get('SELECT COUNT(*) c FROM post_likes WHERE user_id = ?', profile.id).c;
    const holder = profile.onchain_balance >= settings.get('holder_threshold');
    const fstatus = req.user ? friends.status(req.user.id, profile.id) : null;
    const friendCount = friends.friends(profile.id).length;
    res.page('profile', { title: profile.display_name || profile.username, profile, activity, level, likesGiven, holder, fstatus, friendCount, reportCategories: REPORT_CATEGORIES });
  });

  r.get('/search', (req, res) => {
    const q = String(req.query.q ?? '').slice(0, 120);
    const pg = { current: Math.max(1, Number.parseInt(req.query.page, 10) || 1) };
    const result = q ? forum.search(req.user, q, { limit: 20, offset: (pg.current - 1) * 20 }) : { total: 0, rows: [] };
    // Участники: по ID («123», «#123», «id 123», «id:123»), по @логину или по части имени
    let people = [];
    const t = q.trim();
    const idm = t.match(/^(?:#|id\s*[:#]?\s*)?(\d{1,10})$/i);
    if (idm) people = db.all(`SELECT ${PUBLIC_USER_FIELDS} FROM users WHERE id = ?`, Number(idm[1]));
    else if (t.length >= 2 && pg.current === 1) {
      const name = t.replace(/^@/, '');
      const like = `%${name.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      people = db.all(`SELECT ${PUBLIC_USER_FIELDS} FROM users WHERE username = ? COLLATE NOCASE OR username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\'
        ORDER BY (username = ? COLLATE NOCASE) DESC, reputation DESC LIMIT 6`, name, like, like, name);
    }
    res.page('search', { title: q ? `Поиск: ${q}` : 'Поиск', q, result, people, pg: paginate(result.total, pg.current, 20) });
  });

  // Ответственное раскрытие уязвимостей (RFC 9116)
  r.get('/.well-known/security.txt', (req, res) => {
    const expires = new Date(Date.now() + 180 * 86400_000); expires.setUTCHours(0, 0, 0, 0);
    res.type('text/plain').set('Cache-Control', 'public, max-age=86400').send(
      `Contact: ${config.siteUrl}/security\nContact: ${config.siteUrl}/u/AbiumOff\nExpires: ${expires.toISOString()}\nPreferred-Languages: ru, en\nPolicy: ${config.siteUrl}/security\nCanonical: ${config.siteUrl}/.well-known/security.txt\n`);
  });
  r.get('/security.txt', (req, res) => res.redirect(301, '/.well-known/security.txt'));
  r.get('/security', (req, res) => res.page('security', { title: 'Сообщить об уязвимости', description: 'Политика ответственного раскрытия уязвимостей Abium Hub' }));

  r.get('/robots.txt', (req, res) => res.type('text/plain').send(`User-agent: *\nDisallow: /me\nDisallow: /admin\nDisallow: /api\nSitemap: ${config.siteUrl}/sitemap.xml\n`));
  r.get('/sitemap.xml', (req, res) => {
    const threads = forum.latestThreads(null, { limit: 500 }).rows;
    const urls = ['/', '/token', '/forum', '/network', '/leaderboard', ...content.legal().list.map((d) => d.path), ...threads.map((t) => `/forum/t/${t.id}/${t.slug}`)];
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${config.siteUrl}${u}</loc></url>`).join('')}</urlset>`);
  });
  r.get('/health', (req, res) => res.json({ ok: true }));

  return r;
}
