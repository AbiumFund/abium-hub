import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { startApp, registerUser } from './helpers.js';

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.close(); });

test('тикеты: права, жизненный цикл, комментарии, вложения, отчёты, CSV', async () => {
  const adm = t.agent(); const lead = t.agent(); const dev = t.agent(); const mod = t.agent(); const user = t.agent();
  await registerUser(adm, 'tk_admin'); await registerUser(lead, 'tk_lead'); await registerUser(dev, 'tk_dev');
  await registerUser(mod, 'tk_mod'); await registerUser(user, 'tk_user');
  const db = t.ctx.db;
  db.run("UPDATE users SET role = 'admin' WHERE username = 'tk_admin'");
  db.run("UPDATE users SET role = 'moderator', dev_rank = 2 WHERE username = 'tk_lead'");
  db.run("UPDATE users SET role = 'moderator', dev_rank = 1 WHERE username = 'tk_dev'");
  db.run("UPDATE users SET role = 'moderator', dev_rank = 0 WHERE username = 'tk_mod'");
  const idOf = (n) => t.ctx.users.byName(n).id;

  // Доступ: обычный модератор и пользователь — нет
  assert.equal((await mod.get('/admin/tickets')).status, 403);
  assert.notEqual((await user.get('/admin/tickets')).status, 200);
  assert.equal((await dev.get('/admin/tickets')).status, 200);

  // Разработчик создаёт тикет
  await dev.get('/admin/tickets/new');
  assert.equal((await dev.post('/admin/tickets/new', { type: 'bug', priority: 'high', area: 'messages', title: 'abc', body: 'коротко' })).status, 400);
  const cr = await dev.post('/admin/tickets/new', { type: 'bug', priority: 'high', area: 'messages', title: 'Чат не прокручивается', body: 'Шаги: 1) открыть чат 2) отправить фото', tags: 'чат, мобильная', assignee: String(idOf('tk_dev')) });
  assert.equal(cr.status, 302);
  const id = db.get("SELECT id FROM tickets WHERE title = 'Чат не прокручивается'").id;
  const tk = db.get('SELECT * FROM tickets WHERE id = ?', id);
  assert.equal(tk.assignee_id, null, 'разработчик не может назначать при создании');
  assert.equal(tk.status, 'new');
  assert.ok(db.get("SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'ticket'", idOf('tk_lead')), 'главному разработчику пришло уведомление');

  // Разработчик не может закрыть/отклонить чужой тикет, но может взять его себе
  await dev.get(`/admin/tickets/${id}`);
  // Ошибки действий из формы — уведомлением на странице тикета, а не страницей ошибки
  const deny = await dev.post(`/admin/tickets/${id}/status`, { status: 'resolved', resolution: 'ok' });
  assert.equal(deny.status, 302); assert.equal(deny.location, `/admin/tickets/${id}`);
  assert.match((await dev.get(`/admin/tickets/${id}`)).text, /Этот переход статуса вам недоступен/);
  assert.equal((await dev.post(`/admin/tickets/${id}/assign`, { assignee: String(idOf('tk_lead')) })).status, 302);
  assert.equal(db.get('SELECT assignee_id FROM tickets WHERE id = ?', id).assignee_id, null);
  assert.equal((await dev.postJson(`/admin/tickets/${id}/status`, { status: 'resolved', resolution: 'ok' })).status, 403);
  assert.equal((await dev.post(`/admin/tickets/${id}/assign`, { assignee: 'me' })).status, 302);
  assert.equal(db.get('SELECT status FROM tickets WHERE id = ?', id).status, 'accepted');
  assert.equal((await dev.post(`/admin/tickets/${id}/status`, { status: 'in_progress' })).status, 302);
  assert.equal((await dev.post(`/admin/tickets/${id}/status`, { status: 'review' })).status, 302);
  assert.equal((await dev.post(`/admin/tickets/${id}/comment`, { body: 'Исправлено в **scrollToEl**' })).status, 302);

  // Вложение
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#336' } }).png().toBuffer();
  await dev.get(`/admin/tickets/${id}`);
  const up = await dev.request(`/admin/tickets/${id}/attach`, { method: 'POST', body: png, headers: { 'Content-Type': 'image/png', Accept: 'application/json' } });
  assert.equal(up.status, 200);
  const file = db.get('SELECT file FROM ticket_attachments WHERE ticket_id = ?', id).file;
  assert.equal((await dev.get(`/admin/tickets/media/${file}`)).status, 200);
  assert.equal((await mod.get(`/admin/tickets/media/${file}`)).status, 403);
  assert.equal((await lead.get('/admin/tickets/media/..%2F..%2Fabium.db')).status, 404);

  // Главный разработчик решает — без итога нельзя
  await lead.get(`/admin/tickets/${id}`);
  const noNote = await lead.post(`/admin/tickets/${id}/status`, { status: 'rejected', resolution: '' });
  assert.equal(noNote.status, 302, 'отклонение без итога — не ошибка 4xx/5xx, а возврат с подсказкой');
  assert.match((await lead.get(`/admin/tickets/${id}`)).text, /Укажите итог/);
  assert.equal(db.get('SELECT status FROM tickets WHERE id = ?', id).status, 'review');
  await lead.get(`/admin/tickets/${id}`);
  assert.equal((await lead.post(`/admin/tickets/${id}/status`, { status: 'resolved', resolution: 'Проверено на iOS и Android' })).status, 302);
  const done = db.get('SELECT * FROM tickets WHERE id = ?', id);
  assert.equal(done.status, 'resolved'); assert.ok(done.resolved_at && done.closed_at && done.first_response_at);
  assert.match(db.get("SELECT text FROM notifications WHERE user_id = ? AND kind = 'ticket' ORDER BY id DESC", idOf('tk_dev')).text, /Решён/);

  // Страница тикета, список, отчёт и CSV
  const page = (await lead.get(`/admin/tickets/${id}`)).text;
  assert.match(page, /DEV-\d+/); assert.match(page, /<strong>scrollToEl<\/strong>/); assert.match(page, /Проверено на iOS/);
  const list = (await adm.get('/admin/tickets?all=1&q=прокручивается')).text;
  assert.match(list, /Чат не прокручивается/);
  const rep = await adm.get('/admin/tickets/reports?days=30');
  assert.equal(rep.status, 200);
  assert.match(rep.text, /SLA по приоритетам/); assert.match(rep.text, /@tk_dev/);
  const r = t.ctx.tickets.report({ days: 30 });
  assert.equal(r.totals.resolved, 1); assert.equal(r.totals.slaRate, 100);
  assert.equal(r.people.find((p) => p.username === 'tk_dev').resolved, 1);
  const csv = await adm.get('/admin/tickets/export.csv?all=1');
  assert.equal(csv.status, 200);
  assert.match(csv.text, /Код;Заголовок/); assert.match(csv.text, /Чат не прокручивается;Ошибка;Высокий;Решён/);

  // Защита CSV от формул
  await adm.get('/admin/tickets/new');
  await adm.post('/admin/tickets/new', { type: 'task', priority: 'low', area: 'other', title: '=HYPERLINK("x")', body: 'проверка экранирования' });
  assert.match((await adm.get('/admin/tickets/export.csv?all=1')).text, /"'=HYPERLINK\(""x""\)"/);
  // Аудит
  assert.ok(db.get("SELECT 1 FROM audit_log WHERE action = 'ticket.status'"));
});

test('статус «в сети»: точка на аватаре, «был(а)», скрытие онлайна', async () => {
  const { presenceOf } = await import('../src/lib/util.js');
  const now = Date.now();
  assert.equal(presenceOf({ id: 1, last_seen_at: now - 60_000 }, null, now).online, true);
  assert.match(presenceOf({ id: 1, last_seen_at: now - 10 * 60_000 }, null, now).text, /^был\(а\) /);
  assert.equal(presenceOf({ id: 1, last_seen_at: now, hide_online: 1 }, { id: 2, role: 'user' }, now).text, 'был(а) недавно');
  assert.equal(presenceOf({ id: 1, last_seen_at: now, hide_online: 1 }, { id: 2, role: 'admin' }, now).online, true);
  assert.equal(presenceOf({ id: 1, is_system: 1 }), null);

  const a = t.agent(); const b = t.agent();
  await registerUser(a, 'pr_anna'); await registerUser(b, 'pr_boris');
  assert.equal((await a.get('/me/ping')).status, 204);
  const page = (await b.get('/u/pr_anna')).text;
  assert.match(page, /pres-dot on/); assert.match(page, /В сети/);
  t.ctx.db.run("UPDATE users SET last_seen_at = ? WHERE username = 'pr_anna'", Date.now() - 2 * 3600_000);
  t.ctx.db.run("UPDATE sessions SET last_seen_at = ? WHERE user_id = (SELECT id FROM users WHERE username = 'pr_anna')", Date.now());
  const off = (await b.get('/u/pr_anna')).text;
  assert.match(off, /pres-dot off/); assert.match(off, /Был\(а\) 2 ч/);
  t.ctx.db.run("UPDATE users SET hide_online = 1, last_seen_at = ? WHERE username = 'pr_anna'", Date.now());
  const hidden = (await b.get('/u/pr_anna')).text;
  assert.doesNotMatch(hidden, /pres-dot/); assert.match(hidden, /Был\(а\) недавно/);
});

test('закрытый тикет заморожен: ни правок, ни комментариев, ни вложений, ни смены статуса', async () => {
  const a = t.agent();
  await registerUser(a, 'frozenadm');
  t.ctx.db.run("UPDATE users SET role = 'admin' WHERE username = 'frozenadm'");
  const admin = t.ctx.users.byName('frozenadm');
  const tk = t.ctx.tickets.create(admin, { title: 'Тикет для заморозки', body: 'Проверяем, что закрытый тикет нельзя менять', type: 'task' });
  t.ctx.tickets.setStatus(admin, tk.id, 'resolved', { resolution: 'Сделано' });
  assert.throws(() => t.ctx.tickets.comment(admin, tk.id, 'ещё комментарий'), /закрыт/);
  assert.throws(() => t.ctx.tickets.update(admin, tk.id, { title: 'Новый заголовок тикета' }), /закрыт/);
  assert.throws(() => t.ctx.tickets.assign(admin, tk.id, admin.id), /закрыт/);
  assert.throws(() => t.ctx.tickets.setStatus(admin, tk.id, 'in_progress'), /закрыт|недоступен/);
  await assert.rejects(t.ctx.tickets.attach(admin, tk.id, Buffer.from('x')), /закрыт/);
  const page = await a.get(`/admin/tickets/${tk.id}`);
  assert.match(page.text, /Тикет закрыт/);
  assert.doesNotMatch(page.text, new RegExp(`/admin/tickets/${tk.id}/comment`));
  await a.post(`/admin/tickets/${tk.id}/comment`, { body: 'попытка через сайт' });
  assert.equal(t.ctx.db.get("SELECT COUNT(*) c FROM ticket_comments WHERE ticket_id = ? AND kind = 'comment'", tk.id).c, 0);
});
