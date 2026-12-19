import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { startApp, registerUser } from './helpers.js';
import { createMailer } from '../src/lib/mailer.js';

// DEV-24: поддержка, жалоба на заказ, ответы команды, права модераторов и лимиты.
test('поддержка: жалоба на заказ, ответ админа, закрытие и лимиты', async () => {
  const t = await startApp();
  try {
    const { ctx } = t;
    const a = t.agent();
    await registerUser(a, 'buyer24');
    const u = ctx.users.byName('buyer24');
    const tm = Date.now();
    let n = 0;
    const ins = (uid) => Number(ctx.db.run(`INSERT INTO exchange_orders(user_id, asset, network, address, abm, usd_micro, price_micro, rate_micro, amount, created_at, expires_at)
      VALUES (?, 'ETH', 'eth', '0x0000000000000000000000000000000000000001', 100000000, 1, 1, 1, ?, ?, ?)`, uid, String(++n), tm, tm + 3600_000).lastInsertRowid);
    const orderId = ins(u.id);

    const boss = t.agent(); await registerUser(boss, 'boss24');
    ctx.db.run("UPDATE users SET role = 'admin' WHERE username = 'boss24'");

    // кнопка в «Мои заказы» ведёт в поддержку с выбранным заказом
    await a.get('/buy');
    const page = await a.get(`/me/support?order=${orderId}`);
    assert.equal(page.status, 200);
    assert.match(page.text, new RegExp(`value="${orderId}" selected`));

    // жалоба на заказ
    const r = await a.post('/me/support', { category: 'order', order_id: orderId, subject: '', body: 'Оплатил ETH, ABM не пришли' });
    assert.equal(r.status, 302);
    const id = Number(r.location.split('/').pop());
    const sr = ctx.db.get('SELECT * FROM support_requests WHERE id = ?', id);
    assert.equal(sr.order_id, orderId);
    assert.equal(sr.subject, `Заказ №${orderId}`);
    // второе обращение по тому же заказу — нельзя
    assert.equal((await a.post('/me/support', { category: 'order', order_id: orderId, body: 'Ещё раз про тот же заказ' })).status, 409);
    // чужой заказ — нельзя
    const other = t.agent(); await registerUser(other, 'other24');
    const foreign = ins(ctx.users.byName('other24').id);
    assert.equal((await a.post('/me/support', { category: 'order', order_id: foreign, body: 'Это чужой заказ, проверка' })).status, 400);
    // чужое обращение не открыть
    assert.equal((await other.get(`/me/support/${id}`)).status, 404);

    // модератор не видит денежные обращения, админ видит и отвечает
    ctx.db.run("UPDATE users SET role = 'moderator' WHERE username = 'other24'");
    assert.equal((await other.get(`/admin/support/${id}`)).status, 404);
    assert.match((await boss.get('/admin/support')).text, new RegExp(`#${id}`));
    assert.ok(ctx.db.get("SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'support_staff'", ctx.users.byName('boss24').id), 'админ получил уведомление');
    assert.equal((await boss.post(`/admin/support/${id}/reply`, { body: 'Проверили, зачислили вручную.' })).status, 302);
    assert.equal(ctx.db.get('SELECT status FROM support_requests WHERE id = ?', id).status, 'answered');
    assert.ok(ctx.db.get("SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'support'", u.id), 'участник получил уведомление');
    assert.ok(ctx.mailer.list().some((m) => m.content.includes(`обращению #${id}`)), 'и письмо');
    assert.match((await a.get(`/me/support/${id}`)).text, /Команда Abium/);

    // анти-спам: не больше 5 сообщений подряд без ответа
    ctx.support.reply(u, id, 'раз');
    for (let i = 0; i < 4; i++) ctx.db.run('INSERT INTO support_messages(request_id, author_id, is_staff, body, created_at) VALUES (?, ?, 0, ?, ?)', id, u.id, 'ещё', Date.now() - 60_000);
    assert.throws(() => ctx.support.reply(u, id, 'и ещё'), /Дождитесь ответа/);

    // закрытое обращение изменить нельзя
    assert.equal((await a.post(`/me/support/${id}/close`, {})).status, 302);
    assert.equal((await a.post(`/me/support/${id}/reply`, { body: 'после закрытия' })).status, 409);
    assert.equal((await boss.post(`/admin/support/${id}/reply`, { body: 'после закрытия' })).status, 409);

    // лимит открытых обращений
    for (let i = 0; i < 3; i++) ctx.support.create(u, { category: 'other', body: `Вопрос номер ${i} про сайт` });
    assert.throws(() => ctx.support.create(u, { category: 'bug', body: 'Четвёртое открытое обращение' }), /открытых обращения/);
    // HTML не исполняется
    const x = ctx.support.create(ctx.users.byName('boss24'), { category: 'bug', body: '<img src=x onerror=alert(1)> текст' });
    const html = (await boss.get(`/admin/support/${x}`)).text;
    assert.doesNotMatch(html, /<img src=x/);
  } finally {
    await t.close();
  }
});

// Настоящая отправка: письмо уходит на SMTP-сервер, статус пишется в копию .eml.
test('почта: отправка через SMTP и статус в outbox', async () => {
  const got = [];
  const srv = net.createServer((s) => {
    let data = false, buf = '';
    s.write('220 test ESMTP\r\n');
    s.on('data', (chunk) => {
      buf += chunk.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) { if (line === '.') { data = false; s.write('250 OK queued\r\n'); } else got.push(line); continue; }
        if (/^EHLO/i.test(line)) s.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (/^AUTH/i.test(line)) s.write('235 ok\r\n');
        else if (/^DATA/i.test(line)) { data = true; s.write('354 go\r\n'); }
        else if (/^QUIT/i.test(line)) { s.write('221 bye\r\n'); s.end(); }
        else s.write('250 OK\r\n');
      }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abium-mail-'));
  try {
    const m = createMailer({ outboxDir: dir, from: 'Abium Hub <no-reply@abiumhub.ru>',
      smtp: { host: '127.0.0.1', port: srv.address().port, secure: false, insecure: true, user: 'u', pass: 'p' } }, { info() {}, error() {} });
    assert.equal(m.enabled, true);
    const out = await m.send({ to: 'x@example.test', subject: 'Проверка', text: 'Привет' });
    assert.equal(out.sent, true);
    assert.ok(got.some((l) => /^To: x@example\.test/.test(l)));
    assert.match(m.list()[0].content, /X-Abium-Status: sent/);
    // без SMTP — только копия, как раньше
    const off = createMailer({ outboxDir: dir, from: 'a@b' }, { info() {} });
    assert.equal((await off.send({ to: 'y@example.test', subject: 'S', text: 'T' })).sent, false);
  } finally {
    srv.close();
  }
});
