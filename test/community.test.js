import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { startApp, registerUser } from './helpers.js';
import { findBadWord } from '../src/lib/automod.js';

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.close(); });

test('автомодерация: ловит мат и обходы, не трогает обычные слова', () => {
  for (const s of ['ты хуй', 'Х.У.Й', 'п-и-з-д-а', 'xyй', 'cyka', 'бляяяя', 'заебись', 'f u c k', 'порно видео', 'с у к а', 'мудак'])
    assert.ok(findBadWord(s), `не поймано: ${s}`);
  for (const s of ['употреблять', 'застрахуй машину', 'небо', 'хлеб', 'мандарин', 'оскорблять', 'вебинар', 'Bitcoin', 'драчун', 'куница', 'хулиган', 'рубля', 'сеть Abium в regtest'])
    assert.equal(findBadWord(s), null, `ложное срабатывание: ${s}`);
  assert.ok(findBadWord('запретка', ['запрет']), 'доп. стоп-слова из настроек');
});

test('автомодерация: тема, ответ, профиль и логин с матом отклоняются', async () => {
  const a = t.agent();
  await registerUser(a, 'mod_tester');
  const cat = t.ctx.forum.categoryBySlug('general');
  await a.get('/forum/new');
  const bad = await a.post('/forum/new', { category: String(cat.id), title: 'Какая же это х.у.й.н.я', body: 'Текст темы нормальный', tags: '' });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /Автомодерация/);
  const bad2 = await a.post('/forum/new', { category: String(cat.id), title: 'Нормальный заголовок темы', body: 'а тут сука мат', tags: '' });
  assert.equal(bad2.status, 400);
  assert.equal(t.ctx.db.get("SELECT COUNT(*) c FROM threads WHERE title LIKE 'Нормальный%'").c, 0);
  await a.get('/me/profile');
  const prof = await a.post('/me/profile', { display_name: 'Pidor', bio: '', location: '', website: '', avatar_hue: '200' });
  assert.equal(prof.status, 400);
  const b = t.agent();
  const reg = await registerUser(b, 'xyesos');
  assert.equal(reg.status, 400);
  assert.equal(t.ctx.users.byName('xyesos'), undefined);
  assert.ok(t.ctx.db.get("SELECT COUNT(*) c FROM audit_log WHERE action = 'automod.blocked'").c >= 3);
});

test('аватар и шапка: загрузка, перекодирование в WebP, отказ для не-картинок', async () => {
  const a = t.agent();
  await registerUser(a, 'pic_owner');
  await a.get('/me/profile');
  const png = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#5b8cff' } }).png().toBuffer();
  const send = (kind, body, type = 'image/png') => fetch(`${t.base}/me/profile/${kind}`, {
    method: 'POST', body, headers: { 'content-type': type, accept: 'application/json', 'x-csrf-token': a.csrf, cookie: [...a.jar].map(([k, v]) => `${k}=${v}`).join('; ') },
  });
  const ok = await send('avatar', png);
  assert.equal(ok.status, 200, await ok.clone().text());
  const { url } = await ok.json();
  assert.match(url, /^\/media\/avatar-\d+-[\w-]+\.webp$/);
  const file = path.join(t.ctx.media.dir, url.split('/').pop());
  assert.equal((await sharp(fs.readFileSync(file)).metadata()).format, 'webp');
  const served = await fetch(t.base + url);
  assert.equal(served.headers.get('content-type'), 'image/webp');
  assert.equal(served.headers.get('x-content-type-options'), 'nosniff');

  const fake = await send('banner', Buffer.from('<svg onload=alert(1)></svg>'), 'image/png');
  assert.equal(fake.status, 400);
  const evil = await send('../../etc', png);
  assert.equal(evil.status, 404);
  const noCsrf = await fetch(`${t.base}/me/profile/avatar`, { method: 'POST', body: png, headers: { 'content-type': 'image/png', cookie: [...a.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
  assert.equal(noCsrf.status, 403);

  // профиль показывает фото
  const page = await a.get('/u/pic_owner');
  assert.match(page.text, /class="avatar avatar-img" src="\/media\/avatar-/);
  // повторная загрузка удаляет старый файл
  await send('avatar', png);
  assert.equal(fs.existsSync(file), false);
});

test('скрытый баланс и поиск участника по ID', async () => {
  const a = t.agent();
  const v = t.agent();
  await registerUser(a, 'hidden_rich');
  await registerUser(v, 'viewer_one');
  const u = t.ctx.users.byName('hidden_rich');
  await a.get('/me/profile');
  await a.post('/me/profile', { display_name: '', bio: '', location: '', website: '', avatar_hue: '200', hide_balance: '1' });
  assert.equal(t.ctx.users.byName('hidden_rich').hide_balance, 1);
  const seen = await v.get('/u/hidden_rich');
  assert.match(seen.text, /скрыт/);
  const own = await a.get('/u/hidden_rich');
  assert.doesNotMatch(own.text, /<span class="dim" title="Участник скрыл баланс">/);
  const lb = await v.get('/leaderboard?by=balance');
  assert.doesNotMatch(lb.text, /hidden_rich/);

  for (const q of [String(u.id), `#${u.id}`, `id:${u.id}`, `ID ${u.id}`]) {
    const r = await v.get(`/search?q=${encodeURIComponent(q)}`);
    assert.match(r.text, /href="\/u\/hidden_rich"/, `поиск по «${q}»`);
  }
  const none = await v.get('/search?q=%2399999');
  assert.match(none.text, /не найден/);
});

test('особый уровень: 100 · Профессионал в профиле', async () => {
  const a = t.agent();
  await registerUser(a, 'pro_user');
  const u = t.ctx.users.byName('pro_user');
  t.ctx.db.run("UPDATE users SET level_override = 100, custom_title = 'Профессионал' WHERE id = ?", u.id);
  const page = await a.get('/u/pro_user');
  assert.match(page.text, /badge-pro[^>]*>★ Ур\. 100 · Профессионал/);
});

test('анимированный аватар остаётся анимацией, рамка вокруг аватара видна другим', async () => {
  const a = t.agent();
  const v = t.agent();
  await registerUser(a, 'anim_owner');
  await registerUser(v, 'anim_viewer');
  await a.get('/me/profile');
  const frames = await Promise.all(['#ff4d4d', '#4dff88', '#5b8cff', '#ffd34d'].map((c) =>
    sharp({ create: { width: 120, height: 120, channels: 3, background: c } }).png().toBuffer()));
  const gif = await sharp(frames, { join: { animated: true } }).gif({ delay: 120, loop: 0 }).toBuffer();
  const res = await fetch(`${t.base}/me/profile/avatar`, {
    method: 'POST', body: gif, headers: { 'content-type': 'image/gif', accept: 'application/json', 'x-csrf-token': a.csrf, cookie: [...a.jar].map(([k, val]) => `${k}=${val}`).join('; ') },
  });
  assert.equal(res.status, 200, await res.clone().text());
  const { url } = await res.json();
  const meta = await sharp(fs.readFileSync(path.join(t.ctx.media.dir, url.split('/').pop())), { animated: true }).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.pages, 4, 'все кадры сохранены');

  // неизвестная рамка не принимается, известная — сохраняется и рисуется у других
  const bad = await a.post('/me/profile', { display_name: '', bio: '', location: '', website: '', avatar_hue: '200', avatar_frame: '<script>' });
  assert.notEqual(t.ctx.users.byName('anim_owner').avatar_frame, '<script>');
  assert.ok(bad.status === 400 || bad.status === 200 || bad.status === 302);
  await a.post('/me/profile', { display_name: '', bio: '', location: '', website: '', avatar_hue: '200', avatar_frame: 'fire' });
  assert.equal(t.ctx.users.byName('anim_owner').avatar_frame, 'fire');
  const seen = await v.get('/u/anim_owner');
  assert.match(seen.text, /class="av-fx fx-fire"/);
  // снятие рамки
  await a.post('/me/profile', { display_name: '', bio: '', location: '', website: '', avatar_hue: '200', avatar_frame: '' });
  assert.doesNotMatch((await v.get('/u/anim_owner')).text, /av-fx fx-fire/);
});
