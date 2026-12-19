import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, registerUser, createAgent } from './helpers.js';

// Telegram API подменяем: запоминаем, что бот отправил, и отвечаем как Telegram.
const sent = [];
const api = async (method, params) => {
  if (method === 'getMe') return { id: 1, username: 'abium_test_bot' };
  sent.push({ method, params });
  return { message_id: sent.length, ...(method === 'sendPhoto' ? { photo: [{ file_id: `f${sent.length}` }] } : {}) };
};
// бот отвечает картинкой с подписью: подпись читаем как текст ответа
const lastText = (chat) => {
  const m = [...sent].reverse().find((x) => (x.method === 'sendPhoto' || x.method === 'sendMessage') && String(x.params.chat_id) === String(chat));
  return m && { ...m.params, text: m.params.caption ?? m.params.text };
};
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
  assert.match(lastText(888).text, /привязанный аккаунт/);
  await tg.handleUpdate(msg(777, '/status'));
  assert.match(lastText(777).text, /Сеть Abium/);

  // язык
  await tg.handleUpdate(cb(777, 'lang:en'));
  assert.equal(t.ctx.users.byName('tg_owner').telegram_lang, 'en');
  await tg.handleUpdate(msg(777, '💰 Balance'));
  assert.match(lastText(777).text, /balance/);

  // все ответы — картинки без эмодзи в подписи
  assert.ok(sent.filter((x) => x.method === 'sendPhoto').length > 0);
  assert.equal(sent.filter((x) => x.method === 'sendMessage').length, 0);
  assert.doesNotMatch(lastText(777).text, /\p{Extended_Pictographic}/u);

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

test('Telegram-бот: язык не привязанного чата сохраняется, кнопка переключает язык ответа', async () => {
  const tg = t.ctx.telegram;
  // Telegram на английском, но пользователь выбрал русский — дальше бот отвечает по-русски
  await tg.handleUpdate(msg(555, '/start', { language_code: 'en' }));
  assert.match(lastText(555).text, /This is the/);
  await tg.handleUpdate(cb(555, 'lang:ru'));
  assert.match(lastText(555).text, /Это бот/);
  assert.equal(lastText(555).reply_markup.keyboard[0][0].text, 'Новости');
  await tg.handleUpdate(msg(555, 'Сеть', { language_code: 'en' }));
  assert.match(lastText(555).text, /Сеть Abium/);
  await tg.handleUpdate(msg(555, '/help', { language_code: 'en' }));
  assert.match(lastText(555).text, /Команды бота/);
  // кнопка со старой английской клавиатуры отвечает по-английски и переключает язык чата
  await tg.handleUpdate(msg(555, 'Network', { language_code: 'ru' }));
  assert.match(lastText(555).text, /Abium network/);
  await tg.handleUpdate(msg(555, '/help', { language_code: 'ru' }));
  assert.match(lastText(555).text, /Bot commands/);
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

// ---------- Обозреватель сети, слежение, новости, тикеты команде ----------
const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);
const H = '0x' + '1'.repeat(64);
let head = 100;
let addrTxs = [];
const fakeChain = {
  native: true,
  labels: { [B]: 'Казна Abium' },
  publicInfo: () => ({ chainId: 7177 }),
  async rpc(m, p) {
    const nowSec = Math.floor(Date.now() / 1000);
    switch (m) {
      case 'eth_blockNumber': return '0x' + head.toString(16);
      case 'eth_getBlockByNumber': return { number: p[0], hash: H, timestamp: nowSec - 4, gasUsed: '0x5208', gasLimit: '0x1c9c380', baseFeePerGas: '1000000000', size: '0x220', miner: B, transactions: [H] };
      case 'eth_getTransactionByHash': return p[0] === H ? { hash: H, from: A, to: B, value: (10n ** 18n * 5n).toString(), blockNumber: '0x5a', nonce: '0x1', input: '0x' } : null;
      case 'eth_getTransactionReceipt': return { status: '0x1', gasUsed: '21000', effectiveGasPrice: '1000000000' };
      case 'abium_status': return { chainId: 7177, height: head, headTimestamp: nowSec - 2, avgBlockTime: 2, tps: 0.5, txs24h: 12, totalTxs: 345, pending: 0, baseFee: '1000000000', nextBaseFee: '1000000000', gasLimit: '30000000', accounts: 9, contracts: 4, totalSupply: (21_000_000n * 10n ** 18n).toString(), burnt: '0', consensus: 'Proof of Authority', validator: B, client: 'AbiumNode/v1', hardfork: 'prague', uptime: 7200, genesisHash: H };
      case 'abium_addressInfo': return { address: p[0], balance: (10n ** 18n * 3n).toString(), nonce: 2, isContract: false, codeSize: 0, firstBlock: 1, label: null, txCount: 2 };
      case 'abium_addressTxs': return addrTxs;
      case 'abium_recentBlocks': return [{ number: head, tx_count: 1, timestamp: nowSec - 2 }];
      case 'abium_recentTxs': return [{ hash: H, value: '0', block_number: head, status: 1 }];
      case 'abium_txChart': return [{ d: '2026-12-19', txs: 3 }, { d: '2026-12-20', txs: 6 }];
      default: throw new Error(`no ${m}`);
    }
  },
};

test('Telegram-бот: обозреватель сети, распознавание хеша/адреса/блока, слежение за адресом', async () => {
  const { createTelegram } = await import('../src/services/telegram.js');
  const sent2 = [];
  const api2 = async (method, params) => { if (method === 'getMe') return { username: 'abium_test_bot' }; sent2.push({ method, params }); return { message_id: sent2.length, photo: [{ file_id: 'f' }] }; };
  const last2 = () => { const m = sent2.at(-1); return { ...m.params, text: m.params.caption ?? m.params.text }; };
  const tg = createTelegram({ db: t.ctx.db, config: { ...t.ctx.config, siteUrl: 'https://abiumhub.ru' }, chain: fakeChain, audit: t.ctx.audit, api: api2, logger: { warn() {}, info() {} } });
  await tg.handleUpdate(msg(321, '/status'));
  assert.match(last2().text, /Сеть Abium<\/b> — работает/);
  await tg.handleUpdate(msg(321, '90'));
  assert.match(last2().text, /Блок #90/);
  assert.match(last2().text, /Казна Abium/);
  assert.ok(last2().reply_markup.inline_keyboard[0].some((b) => b.callback_data === 'b:91'));
  await tg.handleUpdate(msg(321, H));
  assert.match(last2().text, /успешно/);
  assert.match(last2().text, /5 ABM/);
  assert.match(last2().text, /0,000021 ABM/); // комиссия 21000 газа × 1 gwei не округляется до нуля
  await tg.handleUpdate(msg(321, A));
  assert.match(last2().text, /3 ABM/);
  for (const c of ['/gas', '/supply', '/chart', '/node', '/rpc', '/blocks', '/txs']) {
    await tg.handleUpdate(msg(321, c));
    assert.doesNotMatch(last2().text, /не ответила|не подключена/, c);
  }
  assert.match(last2().text, /Последние транзакции/);
  // кнопка «Следить» под адресом и уведомление о новой транзакции
  await tg.handleUpdate(cb(321, `w:add:${A}`));
  assert.equal(t.ctx.db.get("SELECT last_block b FROM tg_watch WHERE chat_id = '321'").b, 100);
  addrTxs = [{ hash: H, block_number: 101, from_addr: B, to_addr: A, value: (10n ** 18n * 7n).toString(), status: 1, timestamp: Math.floor(Date.now() / 1000) }];
  head = 101;
  await tg.pollWatch();
  assert.match(last2().text, /Входящая: <b>\+7 ABM/);
  const n = sent2.length;
  await tg.pollWatch(); // повторно та же транзакция не приходит
  assert.equal(sent2.length, n);
  await tg.handleUpdate(msg(321, '/watch'));
  assert.match(last2().text, new RegExp(A));
  await tg.handleUpdate(msg(321, `/unwatch ${A}`));
  assert.equal(t.ctx.db.get("SELECT COUNT(*) c FROM tg_watch WHERE chat_id = '321'").c, 0);
  // английский
  await tg.handleUpdate(cb(321, 'lang:en'));
  await tg.handleUpdate(msg(321, '/gas'));
  assert.match(last2().text, /Gas on the Abium network/);
  assert.equal(sent2.filter((x) => x.method === 'sendMessage').length, 0);
});

test('Telegram-бот: новый тикет — карточка команде с кнопкой «Взять», уведомления сайта, рассылка новостей', async () => {
  const tg = t.ctx.telegram;
  const db = t.ctx.db;
  const a = t.agent();
  await registerUser(a, 'tg_dev_admin');
  const b = t.agent();
  await registerUser(b, 'tg_author');
  db.run("UPDATE users SET role = 'admin', telegram_id = '901', telegram_lang = 'ru' WHERE username = 'tg_dev_admin'");
  db.run("UPDATE users SET role = 'admin' WHERE username = 'tg_author'");
  const author = t.ctx.users.byName('tg_author');
  sent.length = 0;
  const tk = t.ctx.tickets.create(author, { title: 'Падает обозреватель сети', body: 'При открытии блока 500 ошибка на странице', type: 'bug', priority: 'high' });
  const card = lastText(901);
  assert.match(card.text, new RegExp(`Новый тикет DEV-${tk.id}`));
  assert.match(card.text, /Падает обозреватель/);
  // уведомление «новый тикет» не дублируется обычным уведомлением сайта
  assert.equal(sent.filter((x) => String(x.params.chat_id) === '901').length, 1);
  const take = card.reply_markup.inline_keyboard[0].find((x) => x.callback_data?.startsWith('tk:take:'));
  await tg.handleUpdate({ update_id: 3, callback_query: { id: 'q2', data: take.callback_data, from: { id: 901 }, message: { message_id: 9, chat: { id: 901 }, photo: [{}], reply_markup: card.reply_markup } } });
  assert.equal(db.get('SELECT assignee_id a FROM tickets WHERE id = ?', tk.id).a, t.ctx.users.byName('tg_dev_admin').id);
  await tg.handleUpdate(msg(901, '/tickets'));
  assert.match(lastText(901).text, new RegExp(`DEV-${tk.id}`));
  await tg.handleUpdate(msg(901, 'Админка'));
  assert.match(lastText(901).text, /Сводка для команды/);
  // обычному участнику команды бота недоступны
  await tg.handleUpdate(msg(777, '/tickets'));

  // уведомление сайта пересылается без эмодзи, с кнопкой
  t.ctx.notifications.push(t.ctx.users.byName('tg_dev_admin').id, { kind: 'reply', text: '💬 Ответ в теме «Сеть»', link: '/admin/reports' });
  const fw = lastText(901);
  assert.match(fw.text, /Уведомление с сайта/);
  assert.doesNotMatch(fw.text, /\p{Extended_Pictographic}/u);
  assert.equal(fw.reply_markup.inline_keyboard[0][0].url, `${t.ctx.config.siteUrl.replace(/\/$/, '')}/admin/reports`);
  // в настройках можно выключить пересылку
  await tg.handleUpdate({ update_id: 4, callback_query: { id: 'q3', data: 'set:site', from: { id: 901 }, message: { message_id: 10, chat: { id: 901 }, photo: [{}] } } });
  const before = sent.length;
  t.ctx.notifications.push(t.ctx.users.byName('tg_dev_admin').id, { kind: 'system', text: 'Тест' });
  assert.equal(sent.length, before);

  // новости: первый проход запоминает текущую, новая тема в «Новостях» уходит подписчикам
  await tg.init();
  await tg.pollNews();
  const cat = db.get("SELECT id FROM categories WHERE slug = 'news'").id;
  const tid = Number(db.run('INSERT INTO threads(category_id, user_id, title, slug, last_post_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', cat, author.id, 'Запустили бота в Telegram', 'bot', Date.now(), Date.now()).lastInsertRowid);
  db.run('INSERT INTO posts(thread_id, user_id, body_md, body_html, is_first, created_at) VALUES (?, ?, ?, ?, 1, ?)', tid, author.id, 'Теперь **сеть** и форум — прямо в Telegram.', '', Date.now());
  await tg.handleUpdate(cb(555, 'set:news')); // чат 555 отписывается
  sent.length = 0;
  const n = await tg.pollNews();
  assert.ok(n >= 2);
  const news = sent.filter((x) => /Запустили бота/.test(x.params.caption ?? ''));
  assert.ok(news.some((x) => String(x.params.chat_id) === '901'));
  assert.ok(!news.some((x) => String(x.params.chat_id) === '555'));
  assert.match(news[0].params.caption, /Теперь сеть и форум/);
  assert.equal(await tg.pollNews(), 0); // второй раз не шлётся
  await tg.handleUpdate(msg(901, '/news'));
  assert.match(lastText(901).text, /Запустили бота/);
});

test('Telegram-бот: клавиатура обновляется сама, «Админка» только у администраторов, события тикетов, жалобы и поддержка', async () => {
  const tg = t.ctx.telegram;
  const db = t.ctx.db;
  const a = t.agent(); await registerUser(a, 'tg_dev1');
  const b = t.agent(); await registerUser(b, 'tg_boss');
  db.run("UPDATE users SET role = 'moderator', dev_rank = 1, telegram_id = '931', telegram_lang = 'ru' WHERE username = 'tg_dev1'");
  db.run("UPDATE users SET role = 'admin', telegram_id = '932', telegram_lang = 'ru' WHERE username = 'tg_boss'");
  db.run("INSERT OR IGNORE INTO tg_chats(chat_id, lang) VALUES ('931', 'ru'), ('932', 'ru')");
  sent.length = 0;
  // после обновления бота всем чатам приходит новая клавиатура
  await tg.refreshAllKeyboards();
  const kb = (chat) => lastText(chat).reply_markup.keyboard.flat().map((x) => x.text);
  assert.match(lastText(931).text, /Меню бота обновлено/);
  // клавиатура компактная — одна строка с «Меню»; разделы команды — в меню под сообщением
  assert.deepEqual(kb(931), ['Баланс', 'Сеть', 'Форум', 'Меню']);
  assert.equal(lastText(931).reply_markup.keyboard.length, 1);
  const menu = async (chat) => { await tg.handleUpdate(msg(chat, 'Меню')); return lastText(chat).reply_markup.inline_keyboard.flat().map((x) => x.text); };
  const m1 = await menu(931); const m2 = await menu(932);
  assert.ok(m1.includes('Тикеты') && !m1.includes('Админка'));
  assert.ok(m2.includes('Тикеты') && m2.includes('Админка'));
  // кнопка меню открывает раздел
  sent.length = 0;
  await tg.handleUpdate({ update_id: 99001, callback_query: { id: 'q1', from: { id: 932 }, data: 'm:admin', message: { message_id: 1, chat: { id: 932, type: 'private' } } } });
  assert.match(lastText(932).text, /Сводка/);
  const n = sent.length;
  await tg.refreshAllKeyboards(); // второй раз не шлётся
  assert.equal(sent.length, n);
  // разработчику админка недоступна
  await tg.handleUpdate(msg(931, '/admin'));
  assert.match(lastText(931).text, /только администраторам/);
  await tg.handleUpdate(msg(932, '/admin'));
  assert.match(lastText(932).text, /Сводка/);

  // события тикета: взяли в работу, комментарий, закрытие — автору и главным, но не самому себе
  const dev = t.ctx.users.byName('tg_dev1');
  const boss = t.ctx.users.byName('tg_boss');
  const tk = t.ctx.tickets.create(boss, { title: 'Видеобаннер на главной', body: 'Добавить видео на главную страницу', type: 'task' });
  sent.length = 0;
  t.ctx.tickets.assign(dev, tk.id, dev.id);
  assert.match(lastText(932).text, /Взят в работу: @tg_dev1/);
  assert.equal(sent.filter((x) => String(x.params.chat_id) === '931').length, 0);
  t.ctx.tickets.comment(dev, tk.id, 'Готово, проверьте на **стенде**');
  assert.match(lastText(932).text, /Новый комментарий от @tg_dev1/);
  assert.match(lastText(932).text, /Готово, проверьте на стенде/);
  t.ctx.tickets.setStatus(boss, tk.id, 'resolved', { resolution: 'Видео на главной' });
  assert.match(lastText(931).text, /→ <b>Решён<\/b>/);
  assert.match(lastText(931).text, /Итог: Видео на главной/);

  // жалобы и поддержка — сигналы команды (настройка «Тикеты»), а не «уведомления сайта»
  db.run("UPDATE users SET telegram_site = 0 WHERE username = 'tg_boss'");
  t.ctx.notifications.push(boss.id, { kind: 'report', text: '🚩 Новая жалоба на @spam', link: '/admin/reports' });
  assert.match(lastText(932).text, /Новая жалоба<\/b>\n\nНовая жалоба на @spam/);
  t.ctx.notifications.push(boss.id, { kind: 'support_staff', text: 'Новое обращение #5', link: '/admin/support/5' });
  assert.match(lastText(932).text, /Поддержка/);
  const m = sent.length;
  t.ctx.notifications.push(boss.id, { kind: 'like', text: 'Лайк' });
  assert.equal(sent.length, m);
});
