import { cookieNames } from './security.js';
import { HttpError, clientIp } from '../lib/util.js';
import { sha256 } from '../lib/crypto.js';

/** Загружает пользователя по cookie сессии. Сессия «ожидает 2FA» даёт доступ только к /login/2fa. */
export function loadSession({ config, users }) {
  const names = cookieNames(config);
  return (req, res, next) => {
    const token = req.cookies?.[names.session];
    req.user = null;
    req.session = null;
    if (token) {
      const s = users.sessionFromToken(token);
      if (s) {
        const u = users.byId(s.user_id);
        let banned = u?.status === 'banned';
        if (banned && u.banned_until && u.banned_until < Date.now()) {
          // Срок блокировки истёк — снимаем её автоматически.
          users.liftExpiredBan(u.id);
          u.status = 'active'; u.ban_reason = null; u.banned_until = null;
          banned = false;
        }
        if (!u) {
          users.destroySession(token);
        } else if (banned && !s.mfa_pending) {
          // Заблокированный остаётся в сессии, но не получает req.user: banGuard покажет экран блокировки.
          req.session = { ...s, token, current: s.id_hash === sha256(token) };
          req.bannedUser = u;
        } else {
          req.session = { ...s, token, current: s.id_hash === sha256(token) };
          if (!s.mfa_pending) {
            req.user = u;
            const renewed = users.touchSession(s, clientIp(req));
            if (renewed) setSessionCookie(res, config, { token, maxAge: renewed, remember: true });
          } else {
            req.pendingUser = u;
          }
        }
      }
      if (!req.session) res.clearCookie(names.session, { path: '/' });
    }
    res.locals.user = req.user;
    next();
  };
}

/** Заблокированный участник видит только экран блокировки; доступен выход из аккаунта. */
export function banGuard(req, res, next) {
  const u = req.bannedUser;
  if (!u) return next();
  if (req.method === 'POST' && req.path === '/logout') return next();
  res.status(403);
  if (req.path.startsWith('/api/') || req.xhr || req.get('accept')?.includes('application/json')) {
    return res.json({ error: 'Аккаунт заблокирован', reason: u.ban_reason || 'Нарушение правил', until: u.banned_until ?? null });
  }
  res.page('banned', { title: 'Аккаунт заблокирован', banned: u, robots: 'noindex' });
}

/**
 * Обязательная 2FA для команды (ADMIN_REQUIRE_2FA=true): администратор или модератор без 2FA «заморожен» —
 * на любой странице видит экран с просьбой включить 2FA. Доступны только «Безопасность» (там включается 2FA) и выход.
 */
export const staffTwoFactorGuard = (config) => (req, res, next) => {
  const u = req.user;
  if (!config.adminRequire2fa || !u || u.totp_enabled || !['admin', 'moderator'].includes(u.role)) return next();
  if (req.path === '/me/security' || req.path.startsWith('/me/security/')) return next();
  if (req.method === 'POST' && req.path === '/logout') return next();
  res.status(403);
  if (req.path.startsWith('/api/') || req.xhr || req.get('accept')?.includes('application/json')) {
    return res.json({ error: 'Аккаунт команды заморожен до включения двухфакторной защиты (2FA)' });
  }
  res.page('staff-2fa', { title: 'Аккаунт заморожен', robots: 'noindex' });
};

export function setSessionCookie(res, config, { token, maxAge, remember }) {
  res.cookie(cookieNames(config).session, token, {
    httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/',
    ...(remember ? { maxAge } : {}),
  });
}
export function clearSessionCookie(res, config) {
  res.clearCookie(cookieNames(config).session, { path: '/' });
}

export const requireUser = (req, res, next) => {
  if (req.user) return next();
  if (req.accepts(['html', 'json']) === 'json' || req.path.startsWith('/api/')) return next(new HttpError(401, 'Нужно войти'));
  res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
};

export const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) return requireUser(req, res, next);
  if (!roles.includes(req.user.role)) return next(new HttpError(403, 'Раздел доступен только команде'));
  next();
};

/** Для админки можно потребовать включённую 2FA (ADMIN_REQUIRE_2FA=true). */
export const requireAdmin2fa = (config) => (req, res, next) => {
  if (config.adminRequire2fa && req.user && !req.user.totp_enabled) {
    return res.redirect('/me/security?need2fa=1');
  }
  next();
};

/** Безопасный редирект после входа — только на свои относительные пути. */
export function safeNext(next) {
  const s = String(next ?? '');
  return /^\/(?![/\\])[\w\-./?=&%#]*$/.test(s) ? s : '/me';
}
