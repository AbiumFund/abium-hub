import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import express from 'express';
import ejs from 'ejs';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import { ROOT, loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { createSettings } from './services/settings.js';
import { createAudit } from './services/audit.js';
import { createAutomod } from './lib/automod.js';
import { createMedia } from './services/media.js';
import { createLedger } from './services/ledger.js';
import { createWeeklyReward } from './services/weeklyReward.js';
import { createContent } from './services/content.js';
import { createExchange, createChainAdapters, createRateSource } from './services/exchange.js';
import { createUsers } from './services/users.js';
import { createNotifications } from './services/notifications.js';
import { createForum } from './services/forum.js';
import { createFriends } from './services/friends.js';
import { createChats } from './services/chats.js';
import { createUserReports } from './services/userReports.js';
import { createTickets } from './services/tickets.js';
import { createChain, createNativeNode } from './services/chain/index.js';
import { createTelegram } from './services/telegram.js';
import { createAbiumChain } from './services/chain/abium.js';
import { createWallet } from './services/wallet.js';
import { createMailer } from './lib/mailer.js';
import { detectLang, runWithLang, translateHtml, translateJson, translateJs, LANGS } from './lib/i18n.js';
import { seedCategories } from './services/seed.js';
import { securityHeaders, csrf, csrfEnforce, rateLimits } from './middleware/security.js';
import { loadSession, banGuard, staffTwoFactorGuard } from './middleware/auth.js';
import * as util from './lib/util.js';
import * as view from './lib/view.js';
import { publicRoutes } from './routes/public.js';
import { authRoutes } from './routes/auth.js';
import { forumRoutes } from './routes/forum.js';
import { cabinetRoutes } from './routes/cabinet.js';
import { adminRoutes } from './routes/admin.js';
import { apiRoutes } from './routes/api.js';
import { socialRoutes } from './routes/social.js';
import { messengerRoutes } from './routes/messenger.js';
import { exchangeRoutes } from './routes/exchange.js';
import { createSupport } from './services/support.js';
import { createStaffBadges } from './services/staffBadges.js';

export function createApp(overrides = {}, { logger = console, exchangeAdapters = null, rateSource = null, telegramApi = null } = {}) {
  const config = loadConfig(overrides);
  const db = openDb(config.dbPath);
  // выбранные анимированные рамки аватаров — в память, их рисует view.avatar()
  view.setAvatarFrames(db.all("SELECT username, avatar_frame FROM users WHERE avatar_frame <> ''"));
  const settings = createSettings(db);
  const audit = createAudit(db);
  // Правовые документы, уровни и справочники — из базы (до всего, что считает уровни)
  const content = createContent({ db, audit });
  const ledger = createLedger(db, settings);
  const mailer = createMailer(config.mail, logger);
  const notifications = createNotifications(db);
  const automod = createAutomod({ settings, audit, HttpError: util.HttpError });
  const users = createUsers({ db, config, ledger, settings, audit, mailer, automod });
  const forum = createForum({ db, ledger, settings, notifications, audit, automod });
  // Синхронизация уровней при старте: кто уже набрал опыт на новый уровень, получит уведомление.
  for (const { id } of db.all('SELECT id FROM users WHERE is_system = 0 AND level_override IS NULL')) forum.checkLevelUp(id);
  const friends = createFriends({ db, config, notifications, audit });
  const chats = createChats({ db, config, notifications, friends, audit });
  const userReports = createUserReports({ db, config, audit, notifications });
  const tickets = createTickets({ db, config, audit, notifications });
  const support = createSupport({ db, notifications, audit, mailer, config });
  const staffBadges = createStaffBadges(db);
  const media = createMedia({ db, config, settings, audit });
  const chain = config.chain.mode === 'abium' ? createAbiumChain(config.chain, logger) : createChain(config.chain, logger);
  const native = createNativeNode(config.chain);
  const telegram = createTelegram({ db, config, chain, audit, tickets, logger, api: telegramApi });
  // Уведомления сайта и события (новые тикеты, заявки на вывод, итоги раздачи) — в Telegram
  notifications.onPush((userId, n) => telegram.forwardNotification(userId, n));
  audit.onLog((action, e) => telegram.onAudit(action, e));
  users.onSecurityNotice((u, text) => telegram.notifySecurity(u, text));
  const wallet = createWallet({ db, config, chain, ledger, settings, notifications, audit, users });
  seedCategories(db);
  const weeklyReward = createWeeklyReward({ db, ledger, settings, notifications, audit, logger });
  const exchange = createExchange({ db, ledger, settings, notifications, audit, logger,
    adapters: exchangeAdapters ?? createChainAdapters(config.exchange), rateSource: rateSource ?? createRateSource(config.exchange) });

  const ctx = { config, db, settings, audit, content, automod, media, ledger, mailer, notifications, users, forum, friends, chats, userReports, tickets, support, chain, native, telegram, wallet, weeklyReward, exchange, limits: rateLimits(config), logger };

  const app = express();
  app.set('trust proxy', /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy);
  app.set('x-powered-by', false);
  app.set('views', path.join(ROOT, 'views'));
  app.set('view engine', 'ejs');
  app.engine('ejs', ejs.renderFile);
  if (config.production) app.set('view cache', true);

  app.use(securityHeaders(config));
  app.use(compression());
  // Ссылки на css/js всегда с ?v=хеш содержимого, поэтому статику можно кешировать на год.
  const statics = { maxAge: config.production ? '365d' : 0, immutable: config.production, fallthrough: true, index: false };
  // Публичные картинки (иконка токена для MetaMask) можно загружать с других источников.
  app.use('/static/img', (req, res, next) => { res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'); res.setHeader('Access-Control-Allow-Origin', '*'); next(); });
  // Публичный JSON-RPC: кошельки и dApp обращаются к нему с других источников (без cookie).
  app.use('/rpc', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  // Стикеры с надписью: на английской версии — английская надпись (public/emoji/en)
  app.get('/static/emoji/:file', (req, res, next) => {
    const f = path.basename(req.params.file);
    const en = path.join(ROOT, 'public/emoji/en', f);
    if (!fs.existsSync(en)) return next();
    const cookieLang = /(?:^|;\s*)lang=(ru|en)\b/.exec(req.headers.cookie ?? '')?.[1];
    const l = cookieLang ?? detectLang({ cookies: {}, get: (h) => req.get(h) });
    res.setHeader('Vary', 'Cookie, Accept-Language');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.sendFile(l === 'en' ? en : path.join(ROOT, 'public/emoji', f));
  });
  app.use('/static', express.static(path.join(ROOT, 'public'), statics));
  app.use('/static/vendor/three/build', express.static(path.join(ROOT, 'node_modules', 'three', 'build'), { ...statics, maxAge: '30d' }));
  app.use('/static/vendor/three/examples/jsm', express.static(path.join(ROOT, 'node_modules', 'three', 'examples', 'jsm'), { ...statics, maxAge: '30d' }));
  for (const f of ['inter', 'manrope', 'jetbrains-mono']) {
    app.use(`/static/fonts/${f}`, express.static(path.join(ROOT, 'node_modules', '@fontsource', f, 'files'), { ...statics, maxAge: '30d' }));
  }
  // Загруженные аватарки/шапки: только WebP со случайными именами, без выполнения и без MIME-угадывания
  app.use('/media', express.static(media.dir, {
    maxAge: '30d', immutable: true, index: false, fallthrough: true,
    setHeaders: (res) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Security-Policy', "default-src 'none'"); res.setHeader('Content-Type', 'image/webp'); },
  }));
  app.use(ctx.limits.global);
  app.use(express.urlencoded({ extended: false, limit: '100kb', parameterLimit: 50 }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  // Язык: cookie lang (переключатель /lang/en, /lang/ru) или язык браузера. При en страницы, JSON и скрипты
  // переводятся по словарю src/i18n (см. lib/i18n.js).
  app.get('/lang/:code', (req, res) => {
    const code = LANGS.includes(req.params.code) ? req.params.code : 'ru';
    res.cookie('lang', code, { maxAge: 365 * 86400_000, sameSite: 'lax', secure: config.secureCookies, path: '/' });
    let back = '/';
    try {
      const ref = new URL(String(req.get('referer') ?? ''), config.siteUrl);
      if (ref.origin === new URL(config.siteUrl).origin && !ref.pathname.startsWith('/lang/')) back = ref.pathname + ref.search;
    } catch { /* без возврата */ }
    if (typeof req.query.next === 'string' && /^\/(?!\/)/.test(req.query.next)) back = req.query.next;
    res.redirect(303, back);
  });
  const jsCache = new Map();
  app.get('/static/i18n/en/:file', (req, res, next) => {
    const f = path.basename(req.params.file);
    if (!f.endsWith('.js')) return next();
    const src = [path.join(ROOT, 'public/build', f), path.join(ROOT, 'public/js', f)].find((x) => fs.existsSync(x));
    if (!src) return next();
    const key = `${src}:${fs.statSync(src).mtimeMs}`;
    if (!jsCache.has(key)) jsCache.set(key, translateJs(fs.readFileSync(src, 'utf8')));
    res.type('application/javascript').setHeader('Cache-Control', 'public, max-age=86400');
    res.send(jsCache.get(key));
  });
  app.use((req, res, next) => {
    const l = detectLang(req);
    res.locals.lang = l;
    res.setHeader('Content-Language', l);
    res.vary('Cookie');
    if (l === 'en') {
      const send = res.send.bind(res), json = res.json.bind(res);
      res.json = (body) => json(translateJson(body));
      res.send = (body) => {
        const ct = String(res.get('Content-Type') ?? '');
        if (typeof body === 'string' && (ct.includes('text/html') || (!ct && /^\s*</.test(body)))) body = translateHtml(body);
        return send(body);
      };
    }
    runWithLang(l, next);
  });
  app.use(csrf(config));
  app.use(loadSession(ctx));

  // Общие данные для шаблонов
  // Метка версии статики: меняется при любом изменении css/js, поэтому браузер не держит старые файлы из кеша.
  const assetV = (() => {
    const h = crypto.createHash('sha1');
    for (const dir of ['public/css', 'public/js', 'public/build'].filter((d) => fs.existsSync(path.join(ROOT, d)))) {
      for (const f of fs.readdirSync(path.join(ROOT, dir)).sort()) h.update(f).update(fs.readFileSync(path.join(ROOT, dir, f)));
    }
    return h.digest('hex').slice(0, 10);
  })();
  // Собранная статика (npm run build): минифицированные стили и скрипты, 3D-сцены с three.js в одном файле.
  // Без сборки (разработка) отдаются исходники.
  const built = fs.existsSync(path.join(ROOT, 'public/build/app.css'));
  const assetRu = (file) => (built ? `/static/build/${path.basename(file)}` : `/static/${file}`);
  // английская версия сайта получает скрипты с переведёнными строками
  const asset = (file) => (file.endsWith('.js') && !/(scene|coin)\.js$/.test(file) && util.isEn() ? `/static/i18n/en/${path.basename(file)}` : assetRu(file));
  app.use((req, res, next) => {
    res.locals.u = util;
    res.locals.assetV = assetV;
    res.locals.asset = asset;
    res.locals.v = view;
    res.locals.tgBot = telegram.botName; // пусто, пока бот не настроен

    res.locals.path = req.path;
    res.locals.query = req.query;
    res.locals.settings = settings.all();
    res.locals.chainInfo = chain.publicInfo();
    res.locals.siteUrl = config.siteUrl;
    res.locals.nextRewardAt = weeklyReward.nextDraw();
    res.locals.unread = req.user ? notifications.unreadCount(req.user.id) : 0;
    res.locals.unreadMessages = req.user ? friends.unreadMessages(req.user.id) + chats.unreadTotal(req.user.id) + friends.incomingInviteCount(req.user.id) + chats.invitationCount(req.user.id) : 0;
    res.locals.friendRequests = req.user ? friends.incomingCount(req.user.id) : 0;
    res.locals.supportUnread = req.user ? support.userUnread(req.user.id) : 0;
    res.locals.isStaff = forum.isStaff(req.user);
    res.locals.staffBadges = res.locals.isStaff ? staffBadges(req.user) : { total: 0 };
    res.locals.pres = (target) => util.presenceOf(target, req.user);
    res.locals.flash = null;
    const flash = req.cookies?.abm_flash;
    if (flash) {
      try { res.locals.flash = JSON.parse(Buffer.from(flash, 'base64url').toString('utf8')); } catch { /* ignore */ }
      res.clearCookie('abm_flash', { path: '/' });
    }
    /** Сообщение после редиректа (PRG). */
    res.flash = (type, text) => res.cookie('abm_flash', Buffer.from(JSON.stringify({ type, text })).toString('base64url'), { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/', maxAge: 60_000 });
    /** Рендер страницы внутри общего каркаса. */
    res.page = (view, data = {}) => {
      res.render(`pages/${view}`, data, (err, body) => {
        if (err) return next(err);
        res.render('layout', { ...data, body }, (err2, html) => (err2 ? next(err2) : res.send(html)));
      });
    };
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(csrfEnforce);
  app.use(banGuard);
  app.use(staffTwoFactorGuard(config));

  app.use(publicRoutes(ctx));
  app.use(authRoutes(ctx));
  app.use(forumRoutes(ctx));
  app.use('/buy', exchangeRoutes(ctx));
  app.use(messengerRoutes(ctx));
  app.use('/me', socialRoutes(ctx));
  app.use('/me', cabinetRoutes(ctx));
  app.use('/admin', adminRoutes(ctx));
  app.use('/api/v1', apiRoutes(ctx));

  app.use((req, res, next) => next(util.notFound()));

  // Ошибки: формы получают сообщение обратно, API — JSON, остальное — страница ошибки.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.name === 'ZodError') { err.status = 400; err.expose = true; err.message = err.issues?.[0]?.message ?? 'Проверьте форму'; }
    if (err.type === 'entity.too.large') { err.status = 413; err.message = 'Слишком большой запрос'; }
    const status = err.status ?? err.statusCode ?? 500;
    if (status >= 500) logger.error?.(err);
    const message = status >= 500 && !err.expose ? 'Внутренняя ошибка. Мы уже разбираемся.' : err.message;
    if (req.path.startsWith('/api/') || req.xhr || req.get('accept')?.includes('application/json')) {
      return res.status(status).json({ error: message, fields: err.fields });
    }
    if (err.formView && res.page) {
      res.status(status);
      return res.page(err.formView, { ...(err.formData ?? {}), error: message, fields: err.fields ?? {}, form: req.body ?? {} });
    }
    res.status(status);
    if (!res.page) return res.send(message);
    res.page('error', { status, message, title: status === 404 ? 'Не найдено' : 'Ошибка' });
  });

  return { app, ctx };
}
