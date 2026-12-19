import { Router } from 'express';
import { parse, registerSchema, loginSchema, password as passwordRule, email as emailRule } from '../lib/validate.js';
import { setSessionCookie, clearSessionCookie, safeNext } from '../middleware/auth.js';
import { HttpError, clientIp } from '../lib/util.js';
import { handleForm } from './helpers.js';
import { z } from 'zod';

export function authRoutes({ users, audit, limits, config, telegram }) {
  const r = Router();

  const startSession = (req, res, user, remember) => {
    const s = users.createSession(user.id, { remember, ip: clientIp(req), ua: req.get('user-agent') });
    setSessionCookie(res, config, s);
    req.rotateCsrf();
    users.markLogin(user.id, clientIp(req));
    audit.log('auth.login', { actorId: user.id, targetType: 'user', targetId: user.id, ip: clientIp(req) });
    telegram?.notifyLogin(user, { ip: clientIp(req), ua: req.get('user-agent') });
  };

  // ---------- Вход через Telegram (DEV-31): подтверждение кнопкой в боте ----------
  const TG_COOKIE = 'abm_tg';
  const tgCookieOpts = { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/login', maxAge: 5 * 60_000 };
  r.post('/login/telegram', limits.login, (req, res) => {
    if (!telegram?.enabled || !telegram.botName) throw new HttpError(503, 'Вход через Telegram сейчас недоступен');
    const t = telegram.startLogin({ ip: clientIp(req), ua: req.get('user-agent') });
    res.cookie(TG_COOKIE, JSON.stringify({ id: t.id, b: t.browser, remember: req.body?.remember === 'on' || req.body?.remember === true, next: safeNext(req.body?.next) }), tgCookieOpts);
    res.json({ ok: true, url: t.url });
  });
  r.post('/login/telegram/check', (req, res) => {
    let c = {};
    try { c = JSON.parse(req.cookies[TG_COOKIE] ?? '{}'); } catch { /* ignore */ }
    if (!telegram?.enabled || !c.id) return res.json({ status: 'missing' });
    const r2 = telegram.checkLogin(c.id, c.b);
    if (r2.status !== 'approved') return res.json({ status: r2.status });
    res.clearCookie(TG_COOKIE, { path: '/login' });
    const user = r2.user;
    if (!user) return res.json({ status: 'missing' });
    if (user.totp_enabled) {
      // Telegram заменяет пароль, но не второй фактор: код 2FA всё равно спрашиваем
      const s = users.createSession(user.id, { mfaPending: true, ip: clientIp(req), ua: req.get('user-agent') });
      setSessionCookie(res, config, { ...s, remember: false });
      res.cookie('abm_2fa', JSON.stringify({ remember: !!c.remember, next: safeNext(c.next) }), { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/login', maxAge: 5 * 60_000 });
      return res.json({ status: 'approved', next: '/login/2fa' });
    }
    startSession(req, res, user, !!c.remember);
    audit.log('auth.login_telegram', { actorId: user.id, targetType: 'user', targetId: user.id, ip: clientIp(req) });
    res.json({ status: 'approved', next: safeNext(c.next) });
  });

  r.get('/register', (req, res) => {
    if (req.user) return res.redirect('/me');
    res.page('auth/register', { title: 'Регистрация', form: {}, fields: {} });
  });

  r.post('/register', limits.register, async (req, res) => {
    await handleForm('auth/register', { title: 'Регистрация' }, async () => {
      if (req.body.website_url) throw new HttpError(400, 'Проверьте форму'); // ловушка для ботов (скрытое поле)
      const data = parse(registerSchema, req.body);
      const user = await users.register(data, { ip: clientIp(req) });
      startSession(req, res, user, true);
      res.flash('ok', `Добро пожаловать, ${user.username}! На ваш баланс начислен приветственный бонус ABM.`);
      res.redirect('/me');
    });
  });

  r.get('/login', (req, res) => {
    if (req.user) return res.redirect(safeNext(req.query.next));
    res.page('auth/login', { title: 'Вход', form: { next: req.query.next ?? '' }, fields: {} });
  });

  r.post('/login', limits.login, async (req, res) => {
    await handleForm('auth/login', { title: 'Вход' }, async () => {
      const data = parse(loginSchema, req.body);
      const user = await users.authenticate(data.login, data.password, { ip: clientIp(req) });
      const remember = data.remember === 'on';
      if (user.totp_enabled) {
        // Пароль верный, но нужен второй фактор: выдаём короткую «ожидающую» сессию (5 минут).
        const s = users.createSession(user.id, { mfaPending: true, ip: clientIp(req), ua: req.get('user-agent') });
        setSessionCookie(res, config, { ...s, remember: false });
        res.cookie('abm_2fa', JSON.stringify({ remember, next: safeNext(req.body.next) }), { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/login', maxAge: 5 * 60_000 });
        return res.redirect('/login/2fa');
      }
      startSession(req, res, user, remember);
      res.redirect(safeNext(req.body.next));
    });
  });

  r.get('/login/2fa', (req, res) => {
    if (!req.pendingUser) return res.redirect('/login');
    res.page('auth/twofactor', { title: 'Подтверждение входа', fields: {} });
  });

  r.post('/login/2fa', limits.login, async (req, res) => {
    if (!req.pendingUser) return res.redirect('/login');
    await handleForm('auth/twofactor', { title: 'Подтверждение входа' }, async () => {
      const ok = users.verifySecondFactor(req.pendingUser.id, req.body.code, clientIp(req));
      if (!ok) {
        if (users.noteSecondFactorFail(req.pendingUser.id, clientIp(req))) {
          users.destroySession(req.session.token);
          clearSessionCookie(res, config);
          throw new HttpError(429, 'Слишком много неверных кодов. Вход заблокирован на 15 минут.');
        }
        throw new HttpError(400, 'Неверный код', { fields: { code: 'Неверный код' } });
      }
      let opts = { remember: false, next: '/me' };
      try { opts = { ...opts, ...JSON.parse(req.cookies.abm_2fa ?? '{}') }; } catch { /* ignore */ }
      res.clearCookie('abm_2fa', { path: '/login' });
      users.destroySession(req.session.token);
      startSession(req, res, req.pendingUser, !!opts.remember);
      res.redirect(safeNext(opts.next));
    });
  });

  r.post('/logout', (req, res) => {
    if (req.session) {
      users.destroySession(req.session.token);
      audit.log('auth.logout', { actorId: req.session.user_id, ip: clientIp(req) });
    }
    clearSessionCookie(res, config);
    req.rotateCsrf();
    res.redirect('/');
  });

  r.get('/forgot', (req, res) => res.page('auth/forgot', { title: 'Восстановление доступа', fields: {}, form: {} }));
  r.post('/forgot', limits.mail, async (req, res) => {
    const login = String(req.body.login ?? '').trim().slice(0, 254);
    if (login) users.requestPasswordReset(login, clientIp(req));
    res.page('auth/forgot', { title: 'Восстановление доступа', sent: true, fields: {}, form: {} });
  });

  r.get('/reset/:token', (req, res) => res.page('auth/reset', { title: 'Новый пароль', token: req.params.token, fields: {} }));
  r.post('/reset/:token', limits.login, async (req, res) => {
    await handleForm('auth/reset', { title: 'Новый пароль', token: req.params.token }, async () => {
      const { password } = parse(z.object({ password: passwordRule, password2: z.string() }).refine((d) => d.password === d.password2, { message: 'Пароли не совпадают', path: ['password2'] }), req.body);
      await users.resetPassword(req.params.token, password, clientIp(req));
      res.flash('ok', 'Пароль изменён. Войдите с новым паролем — все прежние сеансы завершены.');
      res.redirect('/login');
    });
  });

  r.get('/verify/:token', (req, res) => {
    const u = users.verifyEmail(req.params.token);
    res.flash(u ? 'ok' : 'error', u ? 'Почта подтверждена. Спасибо!' : 'Ссылка недействительна или устарела.');
    res.redirect(req.user ? '/me' : '/login');
  });

  r.post('/verify/resend', limits.mail, (req, res) => {
    if (!req.user) return res.redirect('/login');
    if (!req.user.email_verified) users.sendVerification(req.user);
    res.flash('ok', 'Письмо отправлено повторно.');
    res.redirect('/me');
  });

  // Проверка доступности логина/почты для живой подсказки в форме регистрации.
  r.get('/register/check', limits.api, (req, res) => {
    const name = String(req.query.username ?? '');
    const mail = String(req.query.email ?? '');
    const out = {};
    if (name) out.username = !users.byName(name);
    if (mail && emailRule.safeParse(mail).success) out.email = true; // не раскрываем занятость почты
    res.json(out);
  });

  return r;
}
