import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, registerUser } from './helpers.js';

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.close(); });

const friendUp = async (a, b, an, bn) => {
  await a.postJson(`/me/friends/${bn}/add`, {});
  await b.postJson(`/me/friends/${an}/accept`, {});
};

test('мессенджер: страница, старые адреса, гость', async () => {
  const a = t.agent();
  await registerUser(a, 'ms_page');
  let r = await a.get('/messenger');
  assert.equal(r.status, 200);
  assert.match(r.text, /data-messenger/);
  assert.match(r.text, /page-messenger/);
  assert.doesNotMatch(r.text, /class="footer/);
  r = await a.get('/me/messages');
  assert.equal(r.status, 301);
  assert.equal(r.location, '/messenger');
  r = await a.get('/me/messages/someone?at=5');
  assert.ok([301, 404].includes(r.status));
  const g = t.agent();
  r = await g.get('/messenger');
  assert.equal(r.status, 302);
  assert.match(r.location, /^\/login/);
});

test('мессенджер: приглашение к диалогу без дружбы', async () => {
  const a = t.agent();
  const b = t.agent();
  await registerUser(a, 'ms_ann');
  await registerUser(b, 'ms_ben');
  await b.get('/messenger');
  await a.get('/messenger/@ms_ben');
  assert.equal((await a.postJson('/me/messages/ms_ben', { body: 'привет' })).status, 403);
  let r = await a.postJson('/messenger/dm-invite/ms_ben', { note: 'по поводу тикета' });
  assert.equal(r.json().status, 'invite_sent');
  assert.equal((await a.postJson('/me/messages/ms_ben', { body: 'привет' })).status, 403);
  // Бен видит приглашение в списке и на странице диалога
  r = await b.get('/messenger');
  assert.match(r.text, /по поводу тикета/);
  r = await b.get('/messenger/@ms_ann');
  assert.match(r.text, /приглашает вас к диалогу/);
  assert.equal((await b.postJson('/messenger/dm-invite/ms_ann/accept', {})).json().status, 'open');
  // Теперь пишут оба, не будучи друзьями
  assert.equal((await a.postJson('/me/messages/ms_ben', { body: 'привет' })).status, 200);
  assert.equal((await b.postJson('/me/messages/ms_ann', { body: 'здравствуй' })).status, 200);
  assert.equal((await a.get('/me/messages/ms_ben/poll')).json().status, 'open');
  // Закрыть диалог — снова нельзя
  await b.postJson('/messenger/dm-invite/ms_ann/drop', {});
  assert.equal((await a.postJson('/me/messages/ms_ben', { body: 'эй' })).status, 403);
});

test('мессенджер: беседы — создание, друзья и приглашения, роли, ссылка, пересылка', async () => {
  const own = t.agent(); const fr = t.agent(); const st = t.agent(); const lk = t.agent();
  await registerUser(own, 'gc_owner');
  await registerUser(fr, 'gc_friend');
  await registerUser(st, 'gc_stranger');
  await registerUser(lk, 'gc_link');
  for (const x of [own, fr, st, lk]) await x.get('/messenger');
  await friendUp(own, fr, 'gc_owner', 'gc_friend');

  let r = await own.postJson('/messenger/chats', { title: 'Команда <разработки>', members: ['gc_friend', 'gc_stranger'] });
  assert.equal(r.status, 200);
  const id = r.json().id;
  const res = Object.fromEntries(r.json().results.map((x) => [x.username, x.result]));
  assert.deepEqual(res, { gc_friend: 'added', gc_stranger: 'invited' });

  // Друг сразу внутри и может писать; незнакомец — только приглашение
  r = await fr.postJson(`/me/chats/${id}`, { body: 'всем привет' });
  assert.equal(r.status, 200);
  const m1 = r.json().message.id;
  assert.equal((await st.postJson(`/me/chats/${id}`, { body: 'я тут?' })).status, 404);
  r = await st.get(`/messenger/g/${id}`);
  assert.match(r.text, /Вступить в беседу/);
  assert.ok(!r.text.includes('Команда <разработки>'), 'название экранируется');
  r = await st.postJson(`/me/chats/${id}/accept`, {});
  assert.equal(r.status, 200);
  assert.equal((await st.postJson(`/me/chats/${id}`, { body: 'теперь да' })).status, 200);

  // Опрос: сообщения других с отправителем, системные сообщения
  const poll = (await own.get(`/me/chats/${id}/poll`)).json();
  const bodies = poll.messages.map((m) => m.body);
  assert.ok(bodies.includes('всем привет') && bodies.includes('теперь да'));
  const fromFriend = poll.messages.find((m) => m.body === 'всем привет');
  assert.equal(fromFriend.sender.username, 'gc_friend');
  assert.equal(fromFriend.mine, false);
  assert.ok(poll.messages.some((m) => m.kind === 'system'));
  assert.ok(t.ctx.chats.unreadTotal(t.ctx.users.byName('gc_friend').id) >= 1);

  // Права: участник не может переименовать и исключать, владелец назначает админа
  assert.equal((await fr.postJson(`/me/chats/${id}/update`, { title: 'Захват' })).status, 403);
  assert.equal((await st.postJson(`/me/chats/${id}/members/gc_friend/remove`, {})).status, 403);
  assert.equal((await own.postJson(`/me/chats/${id}/members/gc_friend/role`, { role: 'admin' })).json().role, 'admin');
  assert.equal((await fr.postJson(`/me/chats/${id}/update`, { title: 'Команда' })).json().title, 'Команда');
  // Админ не может исключить владельца, но может участника
  assert.equal((await fr.postJson(`/me/chats/${id}/members/gc_owner/remove`, {})).status, 403);
  assert.equal((await fr.postJson(`/me/chats/${id}/members/gc_stranger/remove`, {})).status, 200);
  assert.equal((await st.get(`/me/chats/${id}/poll`)).status, 404);

  // Ссылка-приглашение
  r = await own.postJson(`/me/chats/${id}/link`, {});
  const link = r.json().link;
  assert.match(link, /^\/messenger\/join\//);
  r = await lk.get(link);
  assert.match(r.text, /Вступить в беседу/);
  r = await lk.postJson(link, {});
  assert.equal(r.json().id, id);
  await own.postJson(`/me/chats/${id}/link/revoke`, {});
  assert.equal((await t.agent().get(link)).status, 302); // гость — на вход

  // Пересылка из беседы в личный диалог с другом и обратно
  r = await own.postJson('/me/forward', { from: `g:${id}`, to: 'u:gc_friend', ids: [m1] });
  assert.equal(r.json().key, 'u:gc_friend');
  const dm = (await fr.get('/me/messages/gc_owner/poll')).json();
  assert.ok(dm.messages.some((m) => m.body === 'всем привет' && m.forwarded_name));
  const dmId = dm.messages.at(-1).id;
  r = await fr.postJson('/me/forward', { from: 'u:gc_owner', to: `g:${id}`, ids: [dmId] });
  assert.equal(r.json().key, `g:${id}`);
  // В беседу, где тебя нет, переслать нельзя
  assert.equal((await st.postJson('/me/forward', { from: 'u:gc_owner', to: `g:${id}`, ids: [dmId] })).status, 404);

  // Список чатов и живое обновление
  r = await own.get('/messenger/list');
  assert.match(r.json().html, /Команда/);
  assert.equal(typeof r.json().unread, 'number');
  // Поиск участников
  r = await own.get('/messenger/users?q=gc_');
  assert.ok(r.json().users.some((u) => u.username === 'gc_link'));
  assert.ok(!r.json().users.some((u) => u.username === 'gc_owner'));

  // Владелец выходит — владение переходит админу
  await own.postJson(`/me/chats/${id}/leave`, {});
  const info = (await fr.get(`/me/chats/${id}/info`)).json();
  assert.equal(info.role, 'owner');
  assert.ok(!info.members.some((m) => m.username === 'gc_owner'));
});
