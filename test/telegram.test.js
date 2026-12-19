import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, registerUser, createAgent } from './helpers.js';

// Telegram API подменяем: запоминаем, что бот отправил, и отвечаем как Telegram.
const sent = [];
const api = async (method, params) => {
  if (method === 'getMe') return { id: 1, username: 'abium_test_bot' };
  sent.push({ method, params });
  return { message_id: sent.length };
};
const lastText = (chat) => [...sent].reverse().find((m) => m.method === 'sendMessage' && String(m.params.chat_id) === String(chat))?.params;
const msg = (chat, text, from = {}) => ({ update_id: 1, message: { chat: { id: chat, type: 'private' }, from: { id: chat, language_code: 'ru', username: 'tg_user', ...from }, text } });
const cb = (chat, data) => ({ update_id: 2, callback_query: { id: 'q1', data, from: { id: chat }, message: { message_id: 5, chat: { id: chat } } } });

let t;
before(async () => { t = await startApp({}, { telegramApi: api }); await t.ctx.telegram.init(); });
after(async () => { await t.close(); });

test('Telegram-бот: привязка, баланс, язык, вход на сайт с подтверждением, уведомление о входе', async () => {
  const tg = t.ctx.telegram;
  const a = t.agent();
  await registerUser(a, 'tg_owner');
  const sec = await a.get('/me/security');
  assert.match(sec.text, /Привязать Telegram/);

  // привязка по одноразовой ссылке
  const link = (await a.postJson('/me/telegram/link', {})).json();
  assert.match(link.url, /^https:\/\/t\.me\/abium_test_bot\?start=link_[\w-]{32}$/);
  const payload = link.url.split('start=')[1];
  await tg.handleUpdate(msg(777, `/start ${payload}`));
  assert.match(lastText(777).text, /привязан/);
  const u = t.ctx.users.byName('tg_owner');
  assert.equal(u.telegram_id, '777');
  assert.equal((await a.get('/me/telegram/state')).json().linked, true);
  // повторно та же ссылка не работает, а чужой чат по ней не привяжется
  await tg.handleUpdate(msg(888, `/start ${payload}`));
  assert.match(lastText(888).text, /устарела/);
  assert.equal(t.ctx.db.get("SELECT COUNT(*) c FROM users WHERE telegram_id = '888'").c, 0);

  // баланс и статус сети
  await tg.handleUpdate(msg(777, '💰 Баланс'));
  assert.match(lastText(777).text, /ABM/);
  await tg.handleUpdate(msg(888, '/balance'));
  assert.match(lastText(888).text, /не привязан/);
  await tg.handleUpdate(msg(777, '/status'));
  assert.match(lastText(777).text, /Сеть Abium/);

  // язык
  await tg.handleUpdate(cb(777, 'lang:en'));
  assert.equal(t.ctx.users.byName('tg_owner').telegram_lang, 'en');
  await tg.handleUpdate(msg(777, '💰 Balance'));
  assert.match(lastText(777).text, /balance/);

  // вход через Telegram: браузер без сессии
  const b = createAgent(t.base);
  await b.get('/login');
  const start = (await b.postJson('/login/telegram', { remember: 'on' })).json();
  assert.match(start.url, /start=login_/);
  assert.equal((await b.postJson('/login/telegram/check', {})).json().status, 'pending');
  sent.length = 0;
  await tg.handleUpdate(msg(777, `/start ${start.url.split('start=')[1]}`));
  const ask = lastText(777);
  assert.match(ask.text, /Is this you/);
  const okData = ask.reply_markup.inline_keyboard[0][0].callback_data;
  // чужой Telegram не может нажать «да» за владельца
  await tg.handleUpdate(cb(888, okData));
  assert.equal((await b.postJson('/login/telegram/check', {})).json().status, 'pending');
  await tg.handleUpdate(cb(777, okData));
  const done = (await b.postJson('/login/telegram/check', {})).json();
  assert.equal(done.status, 'approved');
  const me = await b.get('/me');
  assert.equal(me.status, 200);
  assert.match(me.text, /tg_owner/);
  // уведомление о входе пришло в Telegram
  assert.match(lastText(777).text, /Login to @tg_owner/);
  // одобрение одноразовое: второй раз не сработает
  assert.notEqual((await b.postJson('/login/telegram/check', {})).json().status, 'approved');

  // чужой браузер не может забрать одобренный вход (нет cookie)
  const c = createAgent(t.base);
  await c.get('/login');
  assert.equal((await c.postJson('/login/telegram/check', {})).json().status, 'missing');

  // отказ
  const d = createAgent(t.base);
  await d.get('/login');
  const s2 = (await d.postJson('/login/telegram', {})).json();
  await tg.handleUpdate(msg(777, `/start ${s2.url.split('start=')[1]}`));
  const noData = lastText(777).reply_markup.inline_keyboard[0][1].callback_data;
  await tg.handleUpdate(cb(777, noData));
  assert.equal((await d.postJson('/login/telegram/check', {})).json().status, 'denied');

  // отвязка с сайта
  await a.get('/me/security');
  await a.post('/me/telegram/unlink', {});
  assert.equal(t.ctx.users.byName('tg_owner').telegram_id, null);
});

test('Telegram-бот выключен без токена: кнопок нет, маршруты отвечают 503', async () => {
  const t2 = await startApp();
  try {
    const a = t2.agent();
    const login = await a.get('/login');
    assert.doesNotMatch(login.text, /Войти через Telegram/);
    const r = await a.postJson('/login/telegram', {});
    assert.equal(r.status, 503);
  } finally { await t2.close(); }
});
