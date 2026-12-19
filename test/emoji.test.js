import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/lib/markdown.js';
import { applyEmoji, emojiPlain, MAX_EMOJI_PER_POST, MAX_STICKERS_PER_POST } from '../src/lib/emoji.js';

// DEV-17: свой набор, без чужих картинок, с лимитами на сообщение.
test('эмодзи и стикеры: коды, unicode, лимиты, безопасность', () => {
  const html = renderMarkdown('Привет 👋 :fire: :nope: 12:30:45');
  assert.match(html, /src="\/static\/emoji\/wave\.svg"/);
  assert.match(html, /src="\/static\/emoji\/fire\.svg"/);
  assert.match(html, /:nope:/, 'неизвестный код остаётся текстом');
  assert.match(html, /12:30:45/);

  // в коде и ссылках не подставляется
  const code = renderMarkdown('`:fire:`\n\n```\n:wave:\n```\n\n[текст :fire:](https://example.com)');
  assert.doesNotMatch(code, /<img/);

  // нельзя подсунуть свою картинку или атрибут
  const evil = renderMarkdown(':fire:" onerror="alert(1) ![x](https://evil.example/a.svg) <img src=x onerror=alert(1)>');
  assert.doesNotMatch(evil, /<img[^>]*onerror|src="https?:/, 'нет чужих картинок и обработчиков');
  for (const m of evil.matchAll(/<img[^>]*src="([^"]+)"/g)) assert.match(m[1], /^\/static\/emoji\/[a-z_]+\.svg$/);
  assert.equal((evil.match(/<img/g) || []).length, 1);
  assert.match(applyEmoji('<p>:../../etc:</p>'), /:..\/..\/etc:/);

  // лимиты
  const many = renderMarkdown(':fire: '.repeat(MAX_EMOJI_PER_POST + 10));
  assert.equal((many.match(/<img/g) || []).length, MAX_EMOJI_PER_POST);
  const st = renderMarkdown(':sticker_hi: '.repeat(MAX_STICKERS_PER_POST + 4));
  assert.equal((st.match(/class="sticker/g) || []).length, MAX_STICKERS_PER_POST);

  // превью для списка чатов
  assert.equal(emojiPlain(':sticker_hi:'), 'Стикер «Привет!»');
  assert.equal(emojiPlain('ок :fire:'), 'ок 🔥');
});
