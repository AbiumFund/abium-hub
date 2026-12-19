import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, registerUser } from './helpers.js';
import { translate, translateHtml, translateJs } from '../src/lib/i18n.js';

test('i18n: словарь, шаблоны, пользовательский текст не трогается', () => {
  assert.equal(translate('Форум'), 'Forum');
  assert.equal(translate('Сейчас к продаже доступно 1 234 ABM'), '1 234 ABM is currently available for sale');
  // имя в кавычках — чужой текст, остаётся как есть
  assert.equal(translate('@vasya ответил(а) в вашей теме «Привет всем»'), '@vasya replied in your topic “Привет всем”');
  // вставка без кавычек должна перевестись целиком, иначе шаблон не применяется
  assert.equal(translate('Ошибка на сайте'), 'Bug on the site');
  const html = translateHtml('<h1>Форум</h1><div class="md"><p>Форум</p></div><p data-noi18n>Форум</p><textarea>Форум</textarea><input type="text" value="Форум"><button title="Новая тема">Ответить</button>');
  assert.equal(html, '<h1>Forum</h1><div class="md"><p>Форум</p></div><p data-noi18n>Форум</p><textarea>Форум</textarea><input type="text" value="Форум"><button title="New topic">Reply</button>');
  assert.equal(translateJs("toast('Скопировано'); const n = `Минимум — ${x} ABM`; // Скопировано"), "toast('Copied'); const n = `Minimum — ${x} ABM`; // Скопировано");
});

test('i18n: переключатель языка, английские страницы и ошибки', async () => {
  const t = await startApp();
  try {
    const a = t.agent();
    let r = await a.get('/forum');
    assert.match(r.text, /<html lang="ru">/);
    assert.match(r.text, /Новая тема|Разделы/);
    r = await a.get('/lang/en?next=/forum');
    assert.equal(r.status, 303);
    assert.equal(r.location, '/forum');
    r = await a.get('/forum');
    assert.match(r.text, /<html lang="en">/);
    assert.match(r.text, /Sections/);
    assert.doesNotMatch(r.text.replace(/<script[\s\S]*?<\/script>/g, '').replace(/data-noi18n[^>]*>[^<]*/g, ''), />[^<]*Разделы/);
    // английские скрипты
    assert.match(r.text, /\/static\/i18n\/en\/app\.js/);
    const js = await a.get('/static/i18n/en/app.js');
    assert.equal(js.status, 200);
    assert.match(js.text, /Copied/);
    // пользовательский пост остаётся на языке автора
    await registerUser(a, 'writer');
    const cat = t.ctx.db.get("SELECT id FROM categories WHERE min_abm = 0 AND staff_only = 0 AND is_hidden = 0 ORDER BY position LIMIT 1");
    t.ctx.db.run("UPDATE users SET role = 'admin' WHERE username = 'writer'");
    const out = t.ctx.forum.createThread(t.ctx.users.byName('writer'), { category: cat.id, title: 'Форум и новая тема', body: 'Форум — это место для обсуждений. Ответить можно ниже.', tags: '' });
    r = { location: `/forum/t/${out.threadId}/${out.slug}` };
    const page = await a.get(r.location);
    assert.match(page.text, /<div class="md"><p>Форум — это место для обсуждений\. Ответить можно ниже\.<\/p>/);
    // JSON-ошибки
    const api = await a.get('/api/v1/nope', { headers: { accept: 'application/json' } });
    assert.match(api.text, /"error":"(Page not found|Not found)"/);
    // обратно на русский
    await a.get('/lang/ru');
    assert.match((await a.get('/forum')).text, /<html lang="ru">/);
  } finally {
    await t.close();
  }
});
