import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, registerUser } from './helpers.js';
import { UNIT } from '../src/lib/util.js';

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.close(); });

test('клуб холдеров: писать можно только с балансом от 500 ABM — даже администратору', async () => {
  const { db, forum } = t.ctx;
  const cat = forum.categoryBySlug('holders');
  assert.equal(cat.min_abm, 500 * UNIT);

  const admin = t.agent();
  await registerUser(admin, 'poor_admin');
  db.run("UPDATE users SET role = 'admin', balance = 0 WHERE username = 'poor_admin'");

  // Админ видит раздел, но писать не может
  const page = await admin.get('/forum/c/holders');
  assert.equal(page.status, 200);
  assert.match(page.text, /Писать — от 500/);
  assert.doesNotMatch(page.text, /forum\/new\?c=holders/);
  await admin.get('/forum/new');
  let r = await admin.post('/forum/new', { category: String(cat.id), title: 'Тема без баланса', body: 'Пробую написать в клуб', tags: '' });
  assert.equal(r.status, 403);
  assert.match(r.text, /от 500 ABM/);

  // Холдер с 500 ABM создаёт тему
  const rich = t.agent();
  await registerUser(rich, 'rich_holder');
  db.run('UPDATE users SET balance = ? WHERE username = ?', 500 * UNIT, 'rich_holder');
  await rich.get('/forum/new');
  r = await rich.post('/forum/new', { category: String(cat.id), title: 'Тема для холдеров', body: 'Привет, клуб!', tags: '' });
  assert.equal(r.status, 302);
  const th = db.get("SELECT id, slug FROM threads WHERE title = 'Тема для холдеров'");
  assert.ok(th);

  // Админ без баланса не может ответить, видит подсказку
  const view = await admin.get(`/forum/t/${th.id}/${th.slug}`);
  assert.match(view.text, /Отвечать в «Клуб холдеров» можно с балансом от 500/);
  r = await admin.post(`/forum/t/${th.id}/reply`, { body: 'Ответ без баланса' });
  assert.equal(r.status, 302); // форма ответа возвращает на тему с сообщением об ошибке
  assert.equal(db.get('SELECT COUNT(*) c FROM posts WHERE thread_id = ?', th.id).c, 1);

  // Участник с 499.99 ABM раздел не видит вовсе
  const almost = t.agent();
  await registerUser(almost, 'almost_holder');
  db.run('UPDATE users SET balance = ? WHERE username = ?', 500 * UNIT - 1, 'almost_holder');
  r = await almost.get(`/forum/t/${th.id}/${th.slug}`);
  assert.equal(r.status, 403);
  assert.equal(db.get('SELECT COUNT(*) c FROM posts WHERE thread_id = ?', th.id).c, 1);
});
