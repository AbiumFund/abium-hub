import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, registerUser } from './helpers.js';

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.close(); });

test('друзья: писать можно только после принятия заявки', async () => {
  const a = t.agent();
  const b = t.agent();
  await registerUser(a, 'alice_fr');
  await registerUser(b, 'bob_fr');

  // До дружбы писать нельзя
  await a.get('/messenger/@bob_fr');
  let r = await a.postJson('/me/messages/bob_fr', { body: 'привет' });
  assert.equal(r.status, 403);
  assert.match(r.json().error, /друзьям или тем, кто принял приглашение/);

  // Заявка отправлена — всё ещё нельзя
  r = await a.postJson('/me/friends/bob_fr/add', {});
  assert.equal(r.json().status, 'outgoing');
  r = await a.postJson('/me/messages/bob_fr', { body: 'привет' });
  assert.equal(r.status, 403);

  // Отправитель не может принять свою же заявку
  r = await a.postJson('/me/friends/bob_fr/accept', {});
  assert.equal(r.status, 400);

  // Боб видит заявку и уведомление
  const page = await b.get('/me/friends');
  assert.match(page.text, /alice_fr/);
  assert.equal(t.ctx.friends.incomingCount(t.ctx.users.byName('bob_fr').id), 1);
  assert.ok(t.ctx.db.get("SELECT COUNT(*) c FROM notifications WHERE kind = 'friend'").c >= 1);

  // Принял — переписка открыта в обе стороны
  r = await b.postJson('/me/friends/alice_fr/accept', {});
  assert.equal(r.json().status, 'friends');
  r = await a.postJson('/me/messages/bob_fr', { body: 'привет, <b>боб</b>' });
  assert.equal(r.status, 200);
  const id = r.json().message.id;
  r = await b.postJson('/me/messages/alice_fr', { body: 'и тебе привет' });
  assert.equal(r.status, 200);

  // Непрочитанные и отметка о прочтении
  assert.equal(t.ctx.friends.unreadMessages(t.ctx.users.byName('bob_fr').id), 1);
  const chat = await b.get('/messenger/@alice_fr');
  assert.ok(chat.text.includes('привет, \\u003cb>боб\\u003c/b>'), 'текст сообщения передаётся безопасным JSON');
  assert.ok(!chat.text.includes('<b>боб</b>'), 'сырой HTML из сообщения не попадает на страницу');
  assert.equal(t.ctx.friends.unreadMessages(t.ctx.users.byName('bob_fr').id), 0);
  const poll = (await a.get(`/me/messages/bob_fr/poll?after=${id}`)).json();
  assert.equal(poll.readUpTo, id);
  assert.equal(poll.messages.length, 1);
  assert.equal(poll.messages[0].body, 'и тебе привет');
  assert.equal(poll.messages[0].mine, false);

  // Удалили из друзей — писать снова нельзя, история осталась
  r = await b.postJson('/me/friends/alice_fr/remove', {});
  assert.equal(r.json().status, 'none');
  r = await a.postJson('/me/messages/bob_fr', { body: 'эй?' });
  assert.equal(r.status, 403);
  const list = await a.get('/messenger');
  assert.match(list.text, /и тебе привет/);
});

test('друзья: встречная заявка принимается сразу, себя добавить нельзя', async () => {
  const a = t.agent();
  const b = t.agent();
  await registerUser(a, 'carol_fr');
  await registerUser(b, 'dave_fr');
  await a.get('/me/friends');
  await b.get('/me/friends');
  assert.equal((await a.postJson('/me/friends/dave_fr/add', {})).json().status, 'outgoing');
  assert.equal((await b.postJson('/me/friends/carol_fr/add', {})).json().status, 'friends');
  assert.equal((await a.postJson('/me/friends/carol_fr/add', {})).status, 400);
  assert.equal((await a.postJson('/me/friends/nobody_here/add', {})).status, 404);

  // Без JS: обычная форма по логину
  const r = await a.post('/me/friends', { username: '@dave_fr' });
  assert.equal(r.status, 302);
  assert.equal(r.location, '/me/friends');

  // Пустое и слишком длинное сообщение
  await a.get('/messenger/@dave_fr');
  assert.equal((await a.postJson('/me/messages/dave_fr', { body: '   ' })).status, 400);
  assert.equal((await a.postJson('/me/messages/dave_fr', { body: 'x'.repeat(2001) })).status, 400);
});

test('друзья: гость отправляется на вход', async () => {
  const g = t.agent();
  const r = await g.get('/me/messages');
  assert.equal(r.status, 302);
  assert.match(r.location, /^\/login/);
});
