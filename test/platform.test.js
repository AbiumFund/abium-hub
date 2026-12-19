import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { startApp, registerUser } from './helpers.js';
import { totpAt, base32Decode } from '../src/lib/crypto.js';
import { renderMarkdown } from '../src/lib/markdown.js';
import { parseAbm, formatAbm, UNIT } from '../src/lib/util.js';

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.close(); });

const currentTotp = (secret) => totpAt(secret, Math.floor(Date.now() / 30000));

test('суммы ABM: разбор и форматирование', () => {
  assert.equal(parseAbm('1'), UNIT);
  assert.equal(parseAbm('0,5'), UNIT / 2);
  assert.equal(parseAbm('0.00000001'), 1);
  assert.equal(parseAbm('1.123456789'), null);
  assert.equal(parseAbm('-1'), null);
  assert.equal(parseAbm('abc'), null);
  assert.equal(formatAbm(150000000), '1,5');
});

test('markdown не пропускает XSS', () => {
  for (const src of [
    '<script>alert(1)</script> <img src=x onerror=alert(1)> <a href="https://e.com" onclick="x">y</a>',
    'текст [x](javascript:alert(1)) и [y](data:text/html,1) ![i](https://e.com/a.png)',
    '<svg onload=alert(1)>', '**<iframe src=//evil>**',
  ]) {
    const html = renderMarkdown(src);
    assert.doesNotMatch(html, /<(script|img|svg|iframe)|<a [^>]*on\w+=|href="(javascript|data):/i, html);
  }
});

test('регистрация: бонус, сессия, валидация, дубликаты', async () => {
  const a = t.agent();
  const r = await registerUser(a, 'alice');
  assert.equal(r.status, 302);
  assert.equal(r.location, '/me');
  const me = await a.get('/me');
  assert.equal(me.status, 200);
  assert.match(me.text, /Привет, alice/);
  const u = t.ctx.users.byName('alice');
  assert.equal(u.balance, t.ctx.settings.get('signup_bonus'));
  assert.match(u.password_hash, /^scrypt\$/);

  const b = t.agent();
  await b.get('/register');
  const dup = await b.post('/register', { username: 'ALICE', email: 'x@example.test', password: 'correct horse battery', password2: 'correct horse battery', agree: 'on' });
  assert.equal(dup.status, 409);
  const weak = await b.post('/register', { username: 'bobby', email: 'b@example.test', password: 'short', password2: 'short', agree: 'on' });
  assert.equal(weak.status, 400);
  assert.match(weak.text, /минимум 10/);
  const reserved = await b.post('/register', { username: 'admin', email: 'a2@example.test', password: 'correct horse battery', password2: 'correct horse battery', agree: 'on' });
  assert.equal(reserved.status, 400);
});

test('CSRF: форма без токена и запрос с чужого Origin отклоняются', async () => {
  const a = t.agent();
  await a.get('/login');
  a.csrf = 'forged';
  const r = await a.post('/login', { login: 'alice', password: 'correct horse battery' });
  assert.equal(r.status, 403);
  const b = t.agent();
  await b.get('/login');
  const res = await fetch(`${t.base}/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example', cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join('; ') },
    body: new URLSearchParams({ _csrf: b.csrf, login: 'alice', password: 'correct horse battery' }),
  });
  assert.equal(res.status, 403);
});

test('вход: неверный пароль, блокировка после серии ошибок', async () => {
  const a = t.agent();
  await registerUser(t.agent(), 'carol');
  await a.get('/login');
  const bad = await a.post('/login', { login: 'carol', password: 'wrong password!!' });
  assert.equal(bad.status, 401);
  const nouser = await a.post('/login', { login: 'nobody_here', password: 'wrong password!!' });
  assert.equal(nouser.status, 401);
  assert.equal(bad.text.includes('Неверный логин или пароль'), nouser.text.includes('Неверный логин или пароль'));
  for (let i = 0; i < 8; i++) await a.post('/login', { login: 'carol', password: 'wrong password!!' });
  const locked = await a.post('/login', { login: 'carol', password: 'correct horse battery' });
  assert.equal(locked.status, 429);
});

test('2FA: включение, вход в два шага, повтор кода запрещён, резервный код', async () => {
  const a = t.agent();
  await registerUser(a, 'dave');
  await a.get('/me/security');
  await a.post('/me/security/2fa/start', {});
  const secret = t.ctx.users.pendingTotpSecret(t.ctx.users.byName('dave').id);
  assert.ok(secret);
  await a.get('/me/security');
  const en = await a.post('/me/security/2fa/enable', { code: currentTotp(secret) });
  assert.equal(en.status, 200);
  const codes = [...en.text.matchAll(/<span>([0-9a-f]{5}-[0-9a-f]{5})<\/span>/g)].map((m) => m[1]);
  assert.equal(codes.length, 10);

  const b = t.agent();
  await b.get('/login');
  const step1 = await b.post('/login', { login: 'dave', password: 'correct horse battery' });
  assert.equal(step1.location, '/login/2fa');
  assert.equal((await b.get('/me')).status, 302, 'до второго фактора кабинет закрыт');
  await b.get('/login/2fa');
  const reused = await b.post('/login/2fa', { code: currentTotp(secret) });
  assert.equal(reused.status, 400, 'код, уже использованный при включении, не принимается повторно');
  const ok = await b.post('/login/2fa', { code: codes[0] });
  assert.equal(ok.status, 302);
  assert.equal((await b.get('/me')).status, 200);

  const c = t.agent();
  await c.get('/login');
  await c.post('/login', { login: 'dave', password: 'correct horse battery' });
  await c.get('/login/2fa');
  assert.equal((await c.post('/login/2fa', { code: codes[0] })).status, 400, 'резервный код одноразовый');
});

test('форум: тема, ответ, награды, лайк, упоминание, чаевые, поиск', async () => {
  const a = t.agent();
  const b = t.agent();
  await registerUser(a, 'erin');
  await registerUser(b, 'frank');
  const cat = t.ctx.forum.categoryBySlug('general');
  await a.get('/forum/new');
  const created = await a.post('/forum/new', { category: String(cat.id), title: 'Как запустить ноду Abium', body: 'Подскажите шаги. @frank ты пробовал?', tags: 'нода, testnet' });
  assert.equal(created.status, 302);
  const url = created.location;
  assert.match(url, /^\/forum\/t\/\d+\/kak-zapustit-nodu-abium$/);
  const thread = await b.get(url);
  assert.equal(thread.status, 200);
  assert.match(thread.text, /Подскажите шаги/);

  const erin = t.ctx.users.byName('erin');
  assert.equal(erin.balance, t.ctx.settings.get('signup_bonus') + t.ctx.settings.get('reward_thread'));
  assert.equal(t.ctx.notifications.unreadCount(t.ctx.users.byName('frank').id), 1, 'упоминание');

  const threadId = url.split('/')[3];
  const rep = await b.post(`/forum/t/${threadId}/reply`, { body: 'Да, по README: go run ./cmd/abiumd' });
  assert.equal(rep.status, 302);
  const firstPost = t.ctx.db.get('SELECT id FROM posts WHERE thread_id = ? AND is_first = 1', threadId).id;

  const like = await b.postJson(`/forum/p/${firstPost}/like`, {});
  assert.deepEqual(like.json(), { liked: true, count: 1 });
  const self = await a.postJson(`/forum/p/${firstPost}/like`, {});
  assert.equal(self.status, 400);
  await b.postJson(`/forum/p/${firstPost}/like`, {}); // снять
  await b.postJson(`/forum/p/${firstPost}/like`, {}); // поставить снова — награда не повторяется
  const likeRewards = t.ctx.db.get("SELECT COUNT(*) c FROM ledger WHERE kind = 'like_reward' AND user_id = ?", erin.id).c;
  assert.equal(likeRewards, 1);

  const before = t.ctx.users.byName('frank').balance;
  const tip = await b.postJson(`/forum/p/${firstPost}/tip`, { amount: '1,5' });
  assert.equal(tip.status, 200);
  assert.equal(t.ctx.users.byName('frank').balance, before - 1.5 * UNIT);
  const tooMuch = await b.postJson(`/forum/p/${firstPost}/tip`, { amount: '99999' });
  assert.equal(tooMuch.status, 400);

  const s = await a.get('/search?q=' + encodeURIComponent('ноду'));
  assert.match(s.text, /Как запустить ноду Abium/);
  assert.deepEqual(t.ctx.ledger.reconcile(), []);
});

test('форум: XSS в сообщении экранируется, чужое сообщение не редактируется', async () => {
  const a = t.agent();
  const b = t.agent();
  await registerUser(a, 'gina');
  await registerUser(b, 'hank');
  const cat = t.ctx.forum.categoryBySlug('offtopic');
  await a.get('/forum/new');
  const r = await a.post('/forum/new', { category: String(cat.id), title: 'Проверка безопасности', body: '<script>alert("x")</script> привет' });
  const page = await b.get(r.location);
  assert.doesNotMatch(page.text, /<script>alert/);
  const postId = t.ctx.db.get('SELECT id FROM posts ORDER BY id DESC LIMIT 1').id;
  await b.get(`/forum/p/${postId}`);
  const edit = await b.post(`/forum/p/${postId}/edit`, { body: 'взлом', title: 'взломано!!' });
  assert.equal(edit.status, 403);
});

test('закрытые разделы: доступ по балансу ABM, только команда пишет в новости', async () => {
  const a = t.agent();
  await registerUser(a, 'ivan');
  assert.equal((await a.get('/forum/c/holders')).status, 403);
  const ivan = t.ctx.users.byName('ivan');
  t.ctx.ledger.apply(ivan.id, 600 * UNIT, 'admin_adjust', { memo: 'test' });
  assert.equal((await a.get('/forum/c/holders')).status, 200);
  await a.get('/forum/new');
  const news = await a.post('/forum/new', { category: String(t.ctx.forum.categoryBySlug('news').id), title: 'Фейковая новость', body: 'Это не команда' });
  assert.equal(news.status, 403);
});

test('кошелёк: привязка подписью, перевод, вывод с резервом, одобрение админом', async () => {
  const a = t.agent();
  await registerUser(a, 'judy');
  const judy = t.ctx.users.byName('judy');
  const wallet = ethers.Wallet.createRandom();
  await a.get('/me/wallet');
  const ch = (await a.postJson('/me/wallet/challenge', { address: wallet.address })).json();
  const wrongSig = await ethers.Wallet.createRandom().signMessage(ch.message);
  assert.equal((await a.postJson('/me/wallet/link', { nonce: ch.nonce, signature: wrongSig })).status, 400);
  const ch2 = (await a.postJson('/me/wallet/challenge', { address: wallet.address })).json();
  const linked = await a.postJson('/me/wallet/link', { nonce: ch2.nonce, signature: await wallet.signMessage(ch2.message) });
  assert.equal(linked.status, 200);
  assert.equal(t.ctx.users.byId(judy.id).wallet_address, wallet.address);
  assert.equal((await a.postJson('/me/wallet/link', { nonce: ch2.nonce, signature: await wallet.signMessage(ch2.message) })).status, 400, 'nonce одноразовый');

  // перевод
  await a.get('/me/wallet');
  await a.post('/me/wallet/send', { to: '@alice', amount: '2', memo: 'спасибо', idem: 'abc' });
  await a.post('/me/wallet/send', { to: '@alice', amount: '2', memo: 'спасибо', idem: 'abc' }); // двойной клик
  assert.equal(t.ctx.users.byId(judy.id).balance, t.ctx.settings.get('signup_bonus') - 2 * UNIT);

  // вывод: аккаунт слишком новый
  t.ctx.ledger.apply(judy.id, 100 * UNIT, 'admin_adjust', { memo: 'test' });
  await a.get('/me/wallet');
  await a.post('/me/wallet/withdraw', { amount: '60', password: 'correct horse battery' });
  assert.equal(t.ctx.db.get('SELECT COUNT(*) c FROM withdrawals WHERE user_id = ?', judy.id).c, 0);
  t.ctx.db.run('UPDATE users SET created_at = created_at - 30 * 86400000 WHERE id = ?', judy.id);
  await a.get('/me/wallet');
  await a.post('/me/wallet/withdraw', { amount: '60', password: 'wrong password!!' });
  assert.equal(t.ctx.db.get('SELECT COUNT(*) c FROM withdrawals WHERE user_id = ?', judy.id).c, 0, 'неверный пароль');
  await a.get('/me/wallet');
  await a.post('/me/wallet/withdraw', { amount: '60', password: 'correct horse battery' });
  const w = t.ctx.db.get('SELECT * FROM withdrawals WHERE user_id = ?', judy.id);
  assert.equal(w.status, 'pending');
  const held = t.ctx.users.byId(judy.id).balance;

  // обычный пользователь в админку не попадает
  assert.equal((await a.get('/admin')).status, 403);

  // админ отклоняет → возврат
  const admin = t.agent();
  await registerUser(admin, 'boss');
  t.ctx.db.run("UPDATE users SET role = 'admin' WHERE username = 'boss'");
  assert.equal((await admin.get('/admin')).status, 200);
  await admin.get('/admin/withdrawals');
  await admin.post(`/admin/withdrawals/${w.id}`, { action: 'reject', note: 'тест' });
  assert.equal(t.ctx.users.byId(judy.id).balance, held + 60 * UNIT);
  assert.deepEqual(t.ctx.ledger.reconcile(), []);
});

test('админ: бан показывает экран блокировки, модератор не меняет роли', async () => {
  const victim = t.agent();
  await registerUser(victim, 'kate');
  const kate = t.ctx.users.byName('kate');
  const mod = t.agent();
  await registerUser(mod, 'moddy');
  t.ctx.db.run("UPDATE users SET role = 'moderator' WHERE username = 'moddy'");
  await mod.get(`/admin/users/${kate.id}`);
  assert.equal((await mod.post(`/admin/users/${kate.id}/role`, { role: 'admin' })).status, 403);
  await mod.post(`/admin/users/${kate.id}/ban`, { reason: 'спам', days: '7' });
  assert.equal(t.ctx.users.byId(kate.id).status, 'banned');
  // Заблокированного не выкидывает: на любой странице — только экран блокировки с причиной и сроком
  for (const url of ['/me', '/forum', '/me/wallet']) {
    const r = await victim.get(url);
    assert.equal(r.status, 403, url);
    assert.match(r.text, /Аккаунт заблокирован/);
    assert.match(r.text, /спам/);
    assert.match(r.text, /осталось/);
  }
  assert.equal((await victim.postJson('/me/profile', { bio: 'x' })).status, 403, 'действия недоступны');
  // Повторный вход — тоже экран блокировки
  const relog = t.agent();
  await relog.get('/login');
  const r = await relog.post('/login', { login: 'kate', password: 'correct horse battery' });
  assert.equal(r.status, 302);
  const page = await relog.get('/');
  assert.equal(page.status, 403);
  assert.match(page.text, /спам/);
  // Выйти можно
  assert.equal((await relog.post('/logout', {})).status, 302);
  assert.equal((await relog.get('/')).status, 200);
  // Истёкший бан снимается сам
  t.ctx.db.run('UPDATE users SET banned_until = ? WHERE id = ?', Date.now() - 1000, kate.id);
  assert.equal((await victim.get('/me')).status, 200);
  assert.equal(t.ctx.users.byId(kate.id).status, 'active');
});

test('иерархия: модератор и разработчик не трогают главного разработчика и равных', async () => {
  const lead = t.agent(); await registerUser(lead, 'leaddev');
  const dev = t.agent(); await registerUser(dev, 'juniordev');
  const mod2 = t.agent(); await registerUser(mod2, 'modtwo');
  t.ctx.db.run("UPDATE users SET role = 'moderator', dev_rank = 2 WHERE username = 'leaddev'");
  t.ctx.db.run("UPDATE users SET role = 'moderator', dev_rank = 1 WHERE username = 'juniordev'");
  t.ctx.db.run("UPDATE users SET role = 'moderator', dev_rank = 0 WHERE username = 'modtwo'");
  const leadU = t.ctx.users.byName('leaddev');
  const modU = t.ctx.users.byName('modtwo');
  await dev.get('/admin/users');
  assert.equal((await dev.post(`/admin/users/${leadU.id}/revoke-sessions`, {})).status, 403, 'разработчик не сбрасывает сеансы главного');
  assert.equal((await dev.post(`/admin/users/${leadU.id}/media/avatar/remove`, {})).status, 403, 'разработчик не удаляет аватар главного');
  assert.equal((await dev.post(`/admin/users/${modU.id}/revoke-sessions`, {})).status, 403, 'равные ранги друг друга не трогают');
  await lead.get('/admin/users');
  assert.equal((await lead.post(`/admin/users/${modU.id}/revoke-sessions`, {})).status, 302, 'главный разработчик может');
  // Посты: разработчик не удаляет пост главного разработчика
  const cat = t.ctx.db.get("SELECT id FROM categories WHERE staff_only = 0 AND min_abm = 0 AND is_hidden = 0 ORDER BY position LIMIT 1");
  const th = t.ctx.forum.createThread(t.ctx.users.byName('leaddev'), { category: cat.id, title: 'Тема главного разработчика', body: 'Текст темы для проверки прав', tags: '' });
  assert.throws(() => t.ctx.forum.deletePost(t.ctx.users.byName('juniordev'), th.postId), /равной или более высокой/);
});

test('сброс пароля по ссылке завершает все сеансы', async () => {
  const a = t.agent();
  await registerUser(a, 'liam');
  const b = t.agent();
  await b.get('/forgot');
  await b.post('/forgot', { login: 'liam' });
  const mail = t.ctx.mailer.list(5).find((m) => m.content.includes('Сброс пароля') && m.content.includes('liam'));
  const token = mail.content.match(/\/reset\/([\w-]+)/)[1];
  await b.get(`/reset/${token}`);
  const r = await b.post(`/reset/${token}`, { password: 'new long passphrase 42', password2: 'new long passphrase 42' });
  assert.equal(r.status, 302);
  assert.equal((await a.get('/me')).status, 302);
  await b.get('/login');
  assert.equal((await b.post('/login', { login: 'liam', password: 'new long passphrase 42' })).status, 302);
  await b.get(`/reset/${token}`);
  assert.equal((await b.post(`/reset/${token}`, { password: 'another long phrase 1', password2: 'another long phrase 1' })).status, 400, 'ссылка одноразовая');
});

test('открытый редирект после входа невозможен', async () => {
  const a = t.agent();
  await registerUser(t.agent(), 'mike');
  await a.get('/login');
  const r = await a.post('/login', { login: 'mike', password: 'correct horse battery', next: '//evil.example/x' });
  assert.equal(r.location, '/me');
});

test('заголовки безопасности', async () => {
  const res = await fetch(`${t.base}/`);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' 'nonce-/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('TOTP совместим с RFC 6238 (тестовый вектор)', () => {
  // RFC 6238, SHA1, секрет "12345678901234567890", T = 59 c → 94287082 (8 цифр) → 287082 (6 цифр)
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(base32Decode(secret).toString(), '12345678901234567890');
  assert.equal(totpAt(secret, 1), '287082');
});
