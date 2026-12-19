import crypto from 'node:crypto';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { hmac, randomToken, safeEqual } from '../lib/crypto.js';
import { HttpError, clientIp } from '../lib/util.js';

/** Заголовки безопасности + строгая CSP с nonce: никакого inline-JS, всё только с нашего домена. */
export function securityHeaders(config) {
  return [
    (req, res, next) => { res.locals.nonce = crypto.randomBytes(16).toString('base64'); next(); },
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", (req, res) => `'nonce-${res.locals.nonce}'`],
          styleSrc: ["'self'"],
          // Только атрибуты style="--h: 210" для цветов аватаров/разделов; в пользовательском HTML style вырезается санитайзером.
          styleSrcAttr: ["'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'"],
          connectSrc: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          objectSrc: ["'none'"],
          ...(config.secureCookies ? { upgradeInsecureRequests: [] } : {}),
        },
      },
      strictTransportSecurity: config.secureCookies ? { maxAge: 63072000, includeSubDomains: true, preload: true } : false,
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
    (req, res, next) => {
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
      next();
    },
  ];
}

// CSRF-cookie живёт столько же, сколько «долгая» сессия: после перезапуска браузера формы не ломаются.
const CSRF_COOKIE_MS = 30 * 24 * 3600 * 1000;
export const cookieNames = (config) => ({
  session: config.secureCookies ? '__Host-abm_sid' : 'abm_sid',
  csrf: config.secureCookies ? '__Host-abm_csrf' : 'abm_csrf',
});

/**
 * CSRF: «подписанный double-submit». В cookie — случайное значение, в форме/заголовке —
 * HMAC(secret, cookie). Плюс проверка Origin/Referer для всех небезопасных методов.
 */
export function csrf(config) {
  const names = cookieNames(config);
  const site = new URL(config.siteUrl);
  return (req, res, next) => {
    let raw = req.cookies?.[names.csrf];
    if (!raw || raw.length > 64) {
      raw = randomToken(24);
      res.cookie(names.csrf, raw, { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/', maxAge: CSRF_COOKIE_MS });
    }
    const token = hmac(config.secret, `csrf:${raw}`);
    res.locals.csrfToken = token;
    req.rotateCsrf = () => {
      const fresh = randomToken(24);
      res.cookie(names.csrf, fresh, { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/', maxAge: CSRF_COOKIE_MS });
      res.locals.csrfToken = hmac(config.secret, `csrf:${fresh}`);
    };
    // Публичный JSON-RPC сети Abium не использует сессию и cookie — CSRF к нему не относится.
    if (req.path === '/rpc') return next();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

    let origin = req.get('origin') ?? null;
    if (!origin && req.get('referer')) { try { origin = new URL(req.get('referer')).origin; } catch { origin = 'invalid'; } }
    const allowed = new Set([site.origin, `${req.protocol}://${req.get('host')}`]);
    // Ошибку не отдаём сразу: её поднимет csrfEnforce() после подготовки шаблонов, чтобы показать нормальную страницу.
    // Временные туннели (localhost.run и т. п.) меняют домен: разрешаем HTTPS-источники с заданным суффиксом.
    // Токен CSRF при этом всё равно обязателен.
    const suffixOk = (o) => { try { const u = new URL(o); return u.protocol === 'https:' && config.originSuffixes.some((s) => u.hostname.endsWith(s)); } catch { return false; } };
    if (origin && !allowed.has(origin) && !suffixOk(origin)) req.csrfError = new HttpError(403, 'Запрос с чужого сайта отклонён');
    const sent = req.get('x-csrf-token') ?? req.body?._csrf;
    if (!req.csrfError && (!sent || !safeEqual(sent, token))) req.csrfError = new HttpError(403, 'Сессия формы устарела — обновите страницу и попробуйте ещё раз');
    next();
  };
}

export const csrfEnforce = (req, res, next) => next(req.csrfError);

const limiter = (config, opts) => (config.disableRateLimit
  ? (req, res, next) => next()
  : rateLimit({
    standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: (req) => clientIp(req),
    handler: (req, res, next) => next(new HttpError(429, opts.message ?? 'Слишком много запросов. Подождите немного.')),
    ...opts,
  }));

export const rateLimits = (config) => ({
  global: limiter(config, { windowMs: 60_000, limit: 300 }),
  login: limiter(config, { windowMs: 15 * 60_000, limit: 20, message: 'Слишком много попыток входа с вашего адреса. Подождите 15 минут.' }),
  register: limiter(config, { windowMs: 60 * 60_000, limit: 6, message: 'Слишком много регистраций с вашего адреса. Попробуйте через час.' }),
  mail: limiter(config, { windowMs: 60 * 60_000, limit: 5, message: 'Слишком много писем. Попробуйте через час.' }),
  write: limiter(config, { windowMs: 60_000, limit: 40, message: 'Слишком много действий подряд. Подождите минуту.' }),
  api: limiter(config, { windowMs: 60_000, limit: 120 }),
});
