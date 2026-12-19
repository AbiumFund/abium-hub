import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, registerUser } from './helpers.js';
import { totpAt } from '../src/lib/crypto.js';
import { UNIT } from '../src/lib/util.js';

// DEV-21: защиты, добавленные по аудиту безопасности.
test('аудит: блокировка после 5 неверных кодов 2FA, лимиты переводов и условия вывода', async () => {
  const t = await startApp();
  try {
    const a = t.agent();
    await registerUser(a, 'secuser');
    const u = t.ctx.users.byName('secuser');
    await a.get('/me/security');
    await a.post('/me/security/2fa/start', {});
    const secret = t.ctx.users.pendingTotpSecret(u.id);
    await a.get('/me/security');
    assert.equal((await a.post('/me/security/2fa/enable', { code: totpAt(secret, Math.floor(Date.now() / 30000)) })).status, 200);

    // 2FA: подбор кода с одного аккаунта блокируется независимо от IP
    const b = t.agent();
    await b.get('/login');
    assert.equal((await b.post('/login', { login: 'secuser', password: 'correct horse battery' })).location, '/login/2fa');
    await b.get('/login/2fa');
    for (let i = 0; i < 4; i++) assert.equal((await b.post('/login/2fa', { code: '000000' })).status, 400);
    assert.equal((await b.post('/login/2fa', { code: '000000' })).status, 429);
    assert.ok(t.ctx.users.byId(u.id).locked_until > Date.now(), 'аккаунт заблокирован');
    const c = t.agent();
    await c.get('/login');
    assert.equal((await c.post('/login', { login: 'secuser', password: 'correct horse battery' })).status, 429, 'вход с другого адреса тоже закрыт');
    assert.ok(t.ctx.db.get("SELECT 1 FROM notifications WHERE user_id = ? AND text LIKE '%заблокирован%'", u.id), 'владелец получил уведомление');

    // Суточный лимит переводов
    const other = t.agent();
    await registerUser(other, 'receiver');
    t.ctx.settings.set('transfer_daily_max', 10 * UNIT);
    t.ctx.ledger.apply(u.id, 100 * UNIT, 'admin_adjust', { memo: 'test' });
    const rid = t.ctx.users.byName('receiver').id;
    t.ctx.ledger.transfer(u.id, rid, 6 * UNIT);
    assert.throws(() => t.ctx.ledger.transfer(u.id, rid, 6 * UNIT), /Лимит переводов/);
    t.ctx.ledger.transfer(u.id, rid, 4 * UNIT);

    // Вывод: 2FA обязательна, пауза после привязки кошелька, суточный лимит
    t.ctx.settings.set('withdraw_min_account_age_days', 0);
    const noTfa = t.ctx.users.byName('receiver');
    t.ctx.db.run("UPDATE users SET wallet_address = '0x00000000000000000000000000000000000000aa', wallet_linked_at = 1 WHERE id = ?", rid);
    t.ctx.ledger.apply(rid, 100 * UNIT, 'admin_adjust', { memo: 'test' });
    assert.throws(() => t.ctx.wallet.requestWithdrawal(t.ctx.users.byId(rid), 60 * UNIT), /2FA|двухфакторн/);
    t.ctx.db.run("UPDATE users SET wallet_address = '0x00000000000000000000000000000000000000bb', wallet_linked_at = ? WHERE id = ?", Date.now(), u.id);
    assert.throws(() => t.ctx.wallet.requestWithdrawal(t.ctx.users.byId(u.id), 60 * UNIT), /привязан недавно/);
    t.ctx.db.run('UPDATE users SET wallet_linked_at = 1 WHERE id = ?', u.id);
    t.ctx.ledger.apply(u.id, 200 * UNIT, 'admin_adjust', { memo: 'test' });
    t.ctx.settings.set('withdraw_daily_max', 100 * UNIT);
    t.ctx.wallet.requestWithdrawal(t.ctx.users.byId(u.id), 60 * UNIT);
    assert.throws(() => t.ctx.wallet.requestWithdrawal(t.ctx.users.byId(u.id), 60 * UNIT), /Лимит вывода/);
    assert.ok(noTfa);
  } finally { await t.close(); }
});

test('security.txt и страница политики раскрытия', async () => {
  const t = await startApp();
  try {
    const a = t.agent();
    const txt = await a.get('/.well-known/security.txt');
    assert.equal(txt.status, 200);
    assert.match(txt.text, /^Contact: /m);
    assert.match(txt.text, /^Expires: /m);
    assert.equal((await a.get('/security')).status, 200);
  } finally { await t.close(); }
});

test('модератор не видит баланс, кошелёк и выводы участников', async () => {
  const t = await startApp();
  try {
    const mod = t.agent();
    await registerUser(mod, 'moduser');
    const victim = t.agent();
    await registerUser(victim, 'richuser');
    t.ctx.db.run("UPDATE users SET role = 'moderator' WHERE username = 'moduser'");
    const rid = t.ctx.users.byName('richuser').id;
    t.ctx.ledger.apply(rid, 777 * 100_000_000, 'admin_adjust', { memo: 'секретная проводка' });
    const page = await mod.get(`/admin/users/${rid}`);
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /Операции ABM|секретная проводка|Баланс</);
    assert.equal((await mod.get('/admin/withdrawals')).status, 403);
    assert.doesNotMatch((await mod.get('/admin/users')).text, /<th class="num">ABM<\/th>/);
  } finally { await t.close(); }
});

test('команда без 2FA заморожена, пока не включит её (ADMIN_REQUIRE_2FA)', async () => {
  const t = await startApp({ ADMIN_REQUIRE_2FA: 'true' });
  try {
    const a = t.agent();
    await registerUser(a, 'frozenmod');
    const u = t.ctx.users.byName('frozenmod');
    assert.equal((await a.get('/forum')).status, 200, 'обычный участник без 2FA не затронут');
    t.ctx.db.run("UPDATE users SET role = 'moderator' WHERE id = ?", u.id);
    for (const path of ['/', '/forum', '/me/wallet', '/admin', '/admin/tickets']) {
      const r = await a.get(path);
      assert.equal(r.status, 403, path);
      assert.match(r.text, /Аккаунт заморожен/);
    }
    const sec = await a.get('/me/security');
    assert.equal(sec.status, 200);
    assert.match(sec.text, /заморожен/);
    await a.post('/me/security/2fa/start', {});
    const secret = t.ctx.users.pendingTotpSecret(u.id);
    await a.get('/me/security');
    assert.equal((await a.post('/me/security/2fa/enable', { code: totpAt(secret, Math.floor(Date.now() / 30000)) })).status, 200);
    assert.equal((await a.get('/forum')).status, 200, 'после включения 2FA аккаунт разморожен');
  } finally { await t.close(); }
});
