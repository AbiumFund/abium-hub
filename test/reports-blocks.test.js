import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { startApp, registerUser } from './helpers.js';

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.close(); });

test('жалоба на профиль: категория, фото, видна только команде', async () => {
  const a = t.agent();
  const bad = t.agent();
  await registerUser(a, 'rep_alice');
  await registerUser(bad, 'rep_troll');

  const prof = await a.get('/u/rep_troll');
  assert.match(prof.text, /Пожаловаться/);
  assert.match(prof.text, /Оскорбления и травля/);

  assert.equal((await a.postJson('/me/report/rep_troll', { category: 'nope' })).status, 400);
  assert.equal((await a.postJson('/me/report/rep_alice', { category: 'spam' })).status, 400, 'на себя нельзя');
  assert.equal((await a.postJson('/me/report/rep_troll', { category: 'other', reason: '' })).status, 400, '«Другое» без описания');

  const r = await a.postJson('/me/report/rep_troll', { category: 'abuse', reason: 'Оскорбляет в личке' });
  assert.equal(r.status, 200);
  const id = r.json().id;
  assert.equal((await a.postJson('/me/report/rep_troll', { category: 'spam' })).status, 409, 'повтор, пока открыта');

  // Фото: сырой файл, только автор жалобы
  const png = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#f00' } }).png().toBuffer();
  const up = (agent) => fetch(`${t.base}/me/report/${id}/image`, { method: 'POST', body: png,
    headers: { 'content-type': 'image/png', accept: 'application/json', 'x-csrf-token': agent.csrf, cookie: [...agent.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
  await bad.get('/me/friends');
  assert.equal((await up(bad)).status, 404, 'чужая жалоба');
  assert.equal((await up(a)).status, 200);
  assert.equal((await up(a)).status, 409, 'фото только одно');
  const rep = t.ctx.db.get('SELECT * FROM user_reports WHERE id = ?', id);
  assert.match(rep.image_file, /^report-\d+-[\w-]+\.webp$/);

  // Фото не лежит в публичном /media и недоступно обычным участникам
  assert.equal((await a.get(`/media/${rep.image_file}`)).status, 404);
  assert.notEqual((await a.get(`/admin/report-media/${rep.image_file}`)).status, 200);

  // Команда видит жалобу и фото
  const admin = t.agent();
  await registerUser(admin, 'rep_admin');
  t.ctx.db.run("UPDATE users SET role = 'admin' WHERE username = 'rep_admin'");
  const page = await admin.get('/admin/reports');
  assert.match(page.text, /@rep_troll/);
  assert.match(page.text, /Оскорбления и травля/);
  assert.match(page.text, /Оскорбляет в личке/);
  const img = await fetch(`${t.base}/admin/report-media/${rep.image_file}`, { headers: { cookie: [...admin.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/webp');

  const closed = await admin.post(`/admin/user-reports/${id}`, { action: 'resolve' });
  assert.equal(closed.status, 302);
  assert.equal(t.ctx.db.get('SELECT status FROM user_reports WHERE id = ?', id).status, 'resolved');
  assert.ok(t.ctx.db.get("SELECT 1 FROM notifications WHERE kind = 'report' AND user_id = (SELECT id FROM users WHERE username = 'rep_alice')"));
});

test('личная блокировка: заблокированный не может писать и звать в друзья', async () => {
  const a = t.agent();
  const b = t.agent();
  await registerUser(a, 'blk_anna');
  await registerUser(b, 'blk_boris');
  await a.get('/me/friends'); await b.get('/me/friends');
  await a.postJson('/me/friends/blk_boris/add', {});
  await b.postJson('/me/friends/blk_anna/accept', {});
  assert.equal((await b.postJson('/me/messages/blk_anna', { body: 'привет' })).status, 200);

  // Анна блокирует Бориса: дружба исчезает, писать нельзя ни ему, ни ей
  assert.equal((await a.postJson('/me/friends/blk_boris/block', {})).json().status, 'blocked');
  const fromB = await b.postJson('/me/messages/blk_anna', { body: 'эй' });
  assert.equal(fromB.status, 403);
  assert.match(fromB.json().error, /ограничил/);
  assert.equal((await b.postJson('/me/friends/blk_anna/add', {})).status, 403);
  assert.equal((await a.postJson('/me/messages/blk_boris', { body: 'тест' })).status, 403);
  assert.equal(t.ctx.friends.areFriends(t.ctx.users.byName('blk_anna').id, t.ctx.users.byName('blk_boris').id), false);

  // Статусы на профиле
  assert.match((await a.get('/u/blk_boris')).text, /Разблокировать/);
  assert.match((await b.get('/u/blk_anna')).text, /Недоступно/);
  assert.match((await a.get('/me/friends')).text, /Заблокированные/);

  // Разблокировала — снова можно звать в друзья
  assert.equal((await a.postJson('/me/friends/blk_boris/unblock', {})).json().status, 'none');
  assert.equal((await b.postJson('/me/friends/blk_anna/add', {})).json().status, 'outgoing');
});

test('личный чат: мат не блокируется, на выделенные сообщения можно пожаловаться', async () => {
  const a = t.agent();
  const b = t.agent();
  await registerUser(a, 'dm_vera');
  await registerUser(b, 'dm_gleb');
  await a.get('/me/friends'); await b.get('/me/friends');
  await a.postJson('/me/friends/dm_gleb/add', {});
  await b.postJson('/me/friends/dm_vera/accept', {});

  // Автомодерация в личке не мешает
  const swear = await b.postJson('/me/messages/dm_vera', { body: 'да ну нахуй, сука' });
  assert.equal(swear.status, 200);
  const m1 = swear.json().message.id;
  const m2 = (await b.postJson('/me/messages/dm_vera', { body: 'ты дура' })).json().message.id;
  const own = (await a.postJson('/me/messages/dm_gleb', { body: 'моё сообщение' })).json().message.id;

  // На свои сообщения жаловаться нельзя
  await a.get('/messenger/@dm_gleb');
  assert.equal((await a.postJson('/me/report/dm_gleb', { category: 'abuse', messages: [own] })).status, 400);
  // Чужая переписка тоже не прикрепляется
  const c = t.agent(); await registerUser(c, 'dm_spy'); await c.get('/me/friends');
  assert.equal((await c.postJson('/me/report/dm_gleb', { category: 'abuse', messages: [m1] })).status, 400);

  // Жалоба с выделенными сообщениями
  const r = await a.postJson('/me/report/dm_gleb', { category: 'abuse', reason: 'Оскорбляет', messages: [m2, m1] });
  assert.equal(r.status, 200);
  assert.equal(r.json().merged, false);
  const id = r.json().id;
  const saved = t.ctx.db.all('SELECT * FROM user_report_messages WHERE report_id = ? ORDER BY message_id', id);
  assert.deepEqual(saved.map((m) => m.body), ['да ну нахуй, сука', 'ты дура']);

  // Новые сообщения дописываются к уже открытой жалобе
  const m3 = (await b.postJson('/me/messages/dm_vera', { body: 'и ещё раз' })).json().message.id;
  const r2 = await a.postJson('/me/report/dm_gleb', { category: 'abuse', messages: [m3] });
  assert.equal(r2.json().merged, true);
  assert.equal(r2.json().id, id);
  assert.equal(t.ctx.db.get('SELECT COUNT(*) c FROM user_report_messages WHERE report_id = ?', id).c, 3);

  // Чат показывает кнопку выделения у сообщений собеседника; админ видит текст в жалобе
  assert.match((await a.get('/messenger/@dm_gleb')).text, /data-select-bar/);
  const admin = t.agent(); await registerUser(admin, 'dm_admin');
  t.ctx.db.run("UPDATE users SET role = 'admin' WHERE username = 'dm_admin'");
  const page = await admin.get('/admin/reports');
  assert.match(page.text, /Сообщения из личного чата \(3\)/);
  assert.match(page.text, /да ну нахуй, сука/);
});

test('личный чат: бегемотик, удаление у себя и у всех, пересылка', async () => {
  const a = t.agent(); const b = t.agent(); const c = t.agent();
  await registerUser(a, 'act_ann'); await registerUser(b, 'act_bob'); await registerUser(c, 'act_cat');
  for (const x of [a, b, c]) await x.get('/me/friends');
  await a.postJson('/me/friends/act_bob/add', {}); await b.postJson('/me/friends/act_ann/accept', {});
  await a.postJson('/me/friends/act_cat/add', {}); await c.postJson('/me/friends/act_ann/accept', {});

  const mb = (await b.postJson('/me/messages/act_ann', { body: 'привет от боба' })).json().message.id;
  const ma = (await a.postJson('/me/messages/act_bob', { body: 'моё' })).json().message.id;

  // Реакция ставится и снимается
  let r = await a.postJson('/me/messages/act_bob/react', { id: mb });
  assert.deepEqual(r.json().message.reactions, [{ emoji: 'hippo', count: 1, mine: true }]);
  // Боб видит её через poll с since
  const poll = (await b.get(`/me/messages/act_ann/poll?after=${ma}&since=1`)).json();
  assert.equal(poll.updates.find((m) => m.id === mb).reactions[0].count, 1);
  r = await a.postJson('/me/messages/act_bob/react', { id: mb });
  assert.deepEqual(r.json().message.reactions, []);
  // Чужую переписку трогать нельзя
  assert.equal((await c.postJson('/me/messages/act_ann/react', { id: mb })).status, 404);

  // Пересылка сообщения Боба Кэт
  const f = await a.postJson('/me/forward', { to: 'act_cat', ids: [mb] });
  assert.equal(f.status, 200);
  const got = (await c.get('/me/messages/act_ann/poll?after=0')).json().messages.at(-1);
  assert.equal(got.body, 'привет от боба'); assert.equal(got.forwarded_name, 'act_bob');
  // Не другу переслать нельзя
  assert.equal((await b.postJson('/me/forward', { to: 'act_cat', ids: [mb] })).status, 403);

  // Чужое у всех удалить нельзя, своё — можно
  assert.equal((await a.postJson('/me/messages/act_bob/delete', { ids: [mb], scope: 'all' })).status, 403);
  assert.equal((await a.postJson('/me/messages/act_bob/delete', { ids: [ma], scope: 'all' })).status, 200);
  const bobView = (await b.get('/me/messages/act_ann/poll?after=0')).json().messages;
  const del = bobView.find((m) => m.id === ma);
  assert.equal(del.deleted, true); assert.equal(del.body, '');

  // Удалить у себя: у Энн пропадает, у Боба остаётся
  assert.equal((await a.postJson('/me/messages/act_bob/delete', { ids: [mb], scope: 'me' })).status, 200);
  assert.ok(!(await a.get('/me/messages/act_bob/poll?after=0')).json().messages.some((m) => m.id === mb));
  assert.ok((await b.get('/me/messages/act_ann/poll?after=0')).json().messages.some((m) => m.id === mb));
  // На удалённое у всех пожаловаться уже нельзя
  assert.equal((await b.postJson('/me/report/act_ann', { category: 'abuse', messages: [ma] })).status, 400);
});

test('антиспам в личке: не больше 5 сообщений за 2 секунды', async () => {
  const a = t.agent(); const b = t.agent();
  await registerUser(a, 'sp_fast'); await registerUser(b, 'sp_slow');
  await a.get('/me/friends'); await b.get('/me/friends');
  await a.postJson('/me/friends/sp_slow/add', {}); await b.postJson('/me/friends/sp_fast/accept', {});
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await a.postJson('/me/messages/sp_slow', { body: `msg ${i}` })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429]);
  const r = await a.postJson('/me/messages/sp_slow', { body: 'ещё' });
  assert.match(r.json().error, /не больше 5 сообщений за 2 секунды/);
  // Лимит личный: собеседник пишет спокойно
  assert.equal((await b.postJson('/me/messages/sp_fast', { body: 'ок' })).status, 200);
  // Через 2 секунды снова можно
  await new Promise((r) => setTimeout(r, 2100));
  assert.equal((await a.postJson('/me/messages/sp_slow', { body: 'снова' })).status, 200);
  assert.equal(t.ctx.db.get("SELECT COUNT(*) c FROM direct_messages WHERE body LIKE 'msg %'").c, 5);
});

test('мессенджер: ответ, правка, закреп, поиск, реакции, фото, «печатает», настройки чата', async () => {
  const sharp = (await import('sharp')).default;
  const a = t.agent(); const b = t.agent(); const c = t.agent();
  await registerUser(a, 'tg_ann'); await registerUser(b, 'tg_bob'); await registerUser(c, 'tg_eve');
  for (const x of [a, b, c]) await x.get('/me/friends');
  await a.postJson('/me/friends/tg_bob/add', {}); await b.postJson('/me/friends/tg_ann/accept', {});

  const m1 = (await b.postJson('/me/messages/tg_ann', { body: 'Встречаемся в 7? https://example.com/place' })).json().message;
  // Ответ
  const r = (await a.postJson('/me/messages/tg_bob', { body: 'Да, давай', reply_to: m1.id })).json().message;
  assert.equal(r.reply.id, m1.id); assert.equal(r.reply.name, 'tg_bob'); assert.match(r.reply.body, /Встречаемся/);
  assert.equal((await c.postJson('/me/messages/tg_ann', { body: 'x', reply_to: m1.id })).status, 403);

  // Правка: только своё
  const e = await a.postJson('/me/messages/tg_bob/edit', { id: r.id, body: 'Да, давай в 8' });
  assert.equal(e.json().message.body, 'Да, давай в 8'); assert.equal(e.json().message.edited, true);
  assert.equal((await a.postJson('/me/messages/tg_bob/edit', { id: m1.id, body: 'взлом' })).status, 403);
  assert.equal((await a.postJson('/me/messages/tg_bob/edit', { id: r.id, body: '  ' })).status, 400);
  // Собеседник видит правку
  const up = (await b.get(`/me/messages/tg_ann/poll?after=${r.id}&since=1`)).json();
  assert.equal(up.updates.find((m) => m.id === r.id).body, 'Да, давай в 8');

  // Реакции: смена эмодзи, неизвестное — нельзя
  assert.deepEqual((await b.postJson('/me/messages/tg_ann/react', { id: r.id, emoji: '🔥' })).json().message.reactions, [{ emoji: '🔥', count: 1, mine: true }]);
  assert.deepEqual((await b.postJson('/me/messages/tg_ann/react', { id: r.id, emoji: '❤️' })).json().message.reactions, [{ emoji: '❤️', count: 1, mine: true }]);
  assert.equal((await b.postJson('/me/messages/tg_ann/react', { id: r.id, emoji: '<script>' })).status, 400);

  // Закреп видят оба
  assert.equal((await b.postJson('/me/messages/tg_ann/pin', { id: m1.id })).json().message.pinned, true);
  assert.equal((await a.get('/me/messages/tg_bob/poll?after=0&since=1')).json().pinned[0].id, m1.id);
  await b.postJson('/me/messages/tg_ann/pin', { id: m1.id, on: false });
  assert.equal((await a.get('/me/messages/tg_bob/poll?after=0&since=1')).json().pinned.length, 0);

  // Поиск (с экранированием LIKE)
  assert.deepEqual((await a.get('/me/messages/tg_bob/search?q=' + encodeURIComponent('в 8'))).json().results.map((x) => x.id), [r.id]);
  assert.equal((await a.get('/me/messages/tg_bob/search?q=%25%25')).json().results.length, 0);

  // «Печатает…»
  await b.postJson('/me/messages/tg_ann/typing', {});
  assert.equal((await a.get(`/me/messages/tg_bob/poll?after=${r.id}`)).json().typing, true);
  await c.postJson('/me/messages/tg_ann/typing', {}); // не друг — не считается
  assert.equal((await a.get(`/me/messages/tg_eve/poll?after=0`)).json().typing, false);

  // Фото: только участникам переписки
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#5b8cff' } }).png().toBuffer();
  const ph = await a.request('/me/messages/tg_bob/photo', { method: 'POST', body: png, headers: { 'Content-Type': 'image/png', 'X-Caption': encodeURIComponent('вид из окна'), Accept: 'application/json' } });
  assert.equal(ph.status, 200);
  const pm = ph.json().message;
  assert.equal(pm.body, 'вид из окна'); assert.equal(pm.image.w, 40);
  assert.equal((await b.get(pm.image.url)).status, 200);
  assert.equal((await c.get(pm.image.url)).status, 404);
  const bad = await a.request('/me/messages/tg_bob/photo', { method: 'POST', body: Buffer.from('not an image'), headers: { 'Content-Type': 'image/png', Accept: 'application/json' } });
  assert.equal(bad.status, 400);

  // Без звука — не считается в непрочитанных; закрепить чат
  const unread = (await b.get('/me/social/counters')).json().messages;
  assert.ok(unread > 0);
  const pr = (await b.postJson('/me/messages/tg_ann/prefs', { muted: true, pinned: true })).json();
  assert.deepEqual(pr.prefs, { pinned: true, muted: true }); assert.equal(pr.unread, 0);
  const list = await b.get('/messenger');
  assert.match(list.text, /conv[^"]*pinned/);

  // Переход к сообщению ?at= и разделитель непрочитанных
  const page = await a.get(`/messenger/@tg_bob?at=${m1.id}`);
  assert.equal(page.status, 200);
  assert.match(page.text, new RegExp(`"jumpTo":${m1.id}`));
});

test('мои жалобы: ответ команды с комментарием приходит автору', async () => {
  const rep = t.agent(); const bad = t.agent(); const adm = t.agent();
  await registerUser(rep, 'mr_rita'); await registerUser(bad, 'mr_troll'); await registerUser(adm, 'mr_admin');
  t.ctx.db.run("UPDATE users SET role = 'admin' WHERE username = 'mr_admin'");
  await rep.get('/me/reports');
  assert.match((await rep.get('/me/reports')).text, /ещё не отправляли жалоб/);
  const id = (await rep.postJson('/me/report/mr_troll', { category: 'spam', reason: 'реклама в личке' })).json().id;
  let page = (await rep.get('/me/reports')).text;
  assert.match(page, /На рассмотрении/); assert.match(page, /@mr_troll/);

  await adm.get('/admin/reports');
  const r = await adm.post(`/admin/user-reports/${id}`, { action: 'resolve', comment: 'Выдали бан на 7 дней' });
  assert.equal(r.status, 302);
  page = (await rep.get('/me/reports')).text;
  assert.match(page, /Подтверждена/); assert.match(page, /Выдали бан на 7 дней/);
  const note = t.ctx.db.get("SELECT text FROM notifications WHERE user_id = (SELECT id FROM users WHERE username = 'mr_rita') AND kind = 'report' ORDER BY id DESC");
  assert.match(note.text, /подтверждена/); assert.match(note.text, /Выдали бан на 7 дней/);
  // Повторно закрыть нельзя
  await adm.get('/admin/reports');
  assert.notEqual((await adm.post(`/admin/user-reports/${id}`, { action: 'dismiss' })).status, 302);

  // Отклонённая жалоба — тоже с ответом
  const id2 = (await rep.postJson('/me/report/mr_troll', { category: 'abuse' })).json().id;
  await adm.get('/admin/reports');
  await adm.post(`/admin/user-reports/${id2}`, { action: 'dismiss', comment: 'Оскорблений не нашли' });
  page = (await rep.get('/me/reports')).text;
  assert.match(page, /Отклонена/); assert.match(page, /Нарушений не найдено/);
  // Чужие жалобы не видны
  assert.match((await bad.get('/me/reports')).text, /ещё не отправляли жалоб/);
});

test('роли «Разработчик» и «Главный разработчик»: права модератора, хром, галочка у главного', async () => {
  const own = t.agent(); const dev = t.agent(); const lead = t.agent();
  await registerUser(own, 'rl_owner'); await registerUser(dev, 'rl_dev'); await registerUser(lead, 'rl_lead');
  t.ctx.db.run("UPDATE users SET role = 'admin', is_owner = 1 WHERE username = 'rl_owner'");
  const idOf = (n) => t.ctx.users.byName(n).id;
  await own.get(`/admin/users/${idOf('rl_dev')}`);
  assert.equal((await own.post(`/admin/users/${idOf('rl_dev')}/role`, { role: 'developer' })).status, 302);
  await own.get(`/admin/users/${idOf('rl_lead')}`);
  await own.post(`/admin/users/${idOf('rl_lead')}/role`, { role: 'lead_developer' });
  assert.deepEqual({ ...t.ctx.db.get("SELECT role, dev_rank FROM users WHERE username = 'rl_dev'") }, { role: 'moderator', dev_rank: 1 });
  assert.deepEqual({ ...t.ctx.db.get("SELECT role, dev_rank FROM users WHERE username = 'rl_lead'") }, { role: 'moderator', dev_rank: 2 });

  const devPage = (await own.get('/u/rl_dev')).text;
  assert.match(devPage, /badge-chrome"[^>]*>.*Разработчик/); assert.doesNotMatch(devPage, /<h1[^>]*>[^<]*<span class="verified"/);
  const leadPage = (await own.get('/u/rl_lead')).text;
  assert.match(leadPage, /badge-chrome lead/); assert.match(leadPage, /Главный разработчик Abium/);
  // Права как у модератора: есть доступ к модерации
  assert.equal((await lead.get('/admin/reports')).status, 200);
  // Снятие роли убирает ранг
  await own.get(`/admin/users/${idOf('rl_lead')}`);
  await own.post(`/admin/users/${idOf('rl_lead')}/role`, { role: 'user' });
  assert.deepEqual({ ...t.ctx.db.get("SELECT role, dev_rank FROM users WHERE username = 'rl_lead'") }, { role: 'user', dev_rank: 0 });
});

test('уровни: опыт за темы, ответы и лайки, уведомление о новом уровне', async () => {
  const { levelOf, xpOf, LEVELS } = await import('../src/lib/util.js');
  assert.ok(LEVELS.length >= 10);
  // Без лайков уровень всё равно растёт от ответов (раньше застревал на «Новичке»)
  assert.equal(xpOf({ post_count: 3, thread_count: 0, reputation: 0 }), 15);
  assert.equal(levelOf(0, { post_count: 3, thread_count: 0, reputation: 0 }).title, 'Участник');
  assert.equal(levelOf(0, { post_count: 1, thread_count: 1, reputation: 4 }).xp, 55);
  assert.equal(levelOf(0, { level_override: 7, custom_title: 'Профессионал' }).special, true);

  const a = t.agent(); const b = t.agent();
  await registerUser(a, 'lv_anna'); await registerUser(b, 'lv_boris');
  const id = t.ctx.users.byName('lv_anna').id;
  t.ctx.db.run('UPDATE users SET post_count = 3, thread_count = 0 WHERE id = ?', id);
  assert.equal(t.ctx.forum.checkLevelUp(id).title, 'Участник');
  assert.equal(t.ctx.forum.checkLevelUp(id), null, 'повторно не уведомляет');
  const n = t.ctx.db.get("SELECT text FROM notifications WHERE user_id = ? AND kind = 'level'", id);
  assert.match(n.text, /Новый уровень: 2 · Участник/);

  const page = await a.get('/levels');
  assert.equal(page.status, 200);
  assert.match(page.text, /Легенда/); assert.match(page.text, /вы здесь/);
  assert.equal((await b.get('/leaderboard')).status, 200);
});
