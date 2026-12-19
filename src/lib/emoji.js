// Анимированные эмодзи и стикеры форума (DEV-17).
// Только свой фиксированный набор SVG из public/emoji: пользователь не может загрузить свою картинку,
// подставить чужой адрес или «тяжёлую» анимацию. Анимация — CSS-трансформации на стороне сайта
// (дёшево для браузера, выключается при «уменьшении движения»), лимит на количество в одном сообщении.

/** code → [подпись, класс анимации, unicode-эквивалент или null] */
export const EMOJI = {
  wave: ['Привет', 'emo-wave', '👋'],
  point_down: ['Вниз', 'emo-bob', '👇'],
  thumbsup: ['Класс', 'emo-pop', '👍'],
  clap: ['Аплодисменты', 'emo-shake', '👏'],
  fire: ['Огонь', 'emo-flicker', '🔥'],
  heart: ['Сердце', 'emo-beat', '❤'],
  joy: ['Смеюсь', 'emo-shake', '😂'],
  cool: ['Круто', 'emo-tilt', '😎'],
  think: ['Хм', 'emo-tilt', '🤔'],
  eyes: ['Смотрю', 'emo-look', '👀'],
  party: ['Праздник', 'emo-pop', '🎉'],
  rocket: ['Ракета', 'emo-fly', '🚀'],
  hundred: ['100', 'emo-pop', '💯'],
  check: ['Готово', 'emo-pop', '✅'],
  star: ['Звезда', 'emo-twinkle', '⭐'],
  gem: ['Бриллиант', 'emo-twinkle', '💎'],
  abm: ['ABM', 'emo-spin', null],
  hippo: ['Бегемотик', 'emo-bob', null],
};
export const STICKERS = {
  sticker_hi: ['Привет!', 'st-wave'],
  sticker_love: ['Люблю', 'st-beat'],
  sticker_lol: ['Ха-ха', 'st-shake'],
  sticker_cool: ['Круто', 'st-bounce'],
  sticker_gm: ['Доброе утро', 'st-float'],
  sticker_moon: ['To the moon', 'st-fly'],
  sticker_sad: ['Грустно', 'st-float'],
  sticker_thanks: ['Спасибо!', 'st-bounce'],
  sticker_abm: ['ABM', 'st-bounce'],
};
export const MAX_EMOJI_PER_POST = 30;
export const MAX_STICKERS_PER_POST = 3;

const UNICODE = new Map(Object.entries(EMOJI).filter(([, v]) => v[2]).map(([k, v]) => [v[2], k]));
const UNICODE_RE = new RegExp(`(${[...UNICODE.keys()].map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\uFE0F?`, 'gu');
const CODE_RE = /:([a-z0-9_]{2,24}):/g;

const img = (code, label, cls, sticker) => sticker
  ? `<img class="sticker ${cls}" src="/static/emoji/${code}.svg" alt="${label}" title="${label}" width="128" height="128" loading="lazy" decoding="async" draggable="false">`
  : `<img class="emo ${cls}" src="/static/emoji/${code}.svg" alt=":${code}:" title="${label}" width="22" height="22" loading="lazy" decoding="async" draggable="false">`;

/**
 * Подставить картинки вместо :кодов: и известных unicode-эмодзи в уже очищенном HTML.
 * Меняется только текст между тегами и не внутри <code>/<pre>/<a>, поэтому в атрибуты и код ничего не попадает.
 */
export function applyEmoji(html) {
  let emo = 0, st = 0;
  const parts = String(html).split(/(<[^>]+>)/);
  let skip = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.startsWith('<')) {
      if (/^<(code|pre|a)\b/i.test(p)) skip++;
      else if (/^<\/(code|pre|a)>/i.test(p)) skip = Math.max(0, skip - 1);
      continue;
    }
    if (skip || !p) continue;
    parts[i] = p
      .replace(UNICODE_RE, (m, u) => `:${UNICODE.get(u)}:`)
      .replace(CODE_RE, (m, code) => {
        if (STICKERS[code]) {
          if (++st > MAX_STICKERS_PER_POST) return m;
          return img(code, STICKERS[code][0], STICKERS[code][1], true);
        }
        if (EMOJI[code]) {
          if (++emo > MAX_EMOJI_PER_POST) return EMOJI[code][2] ?? m;
          return img(code, EMOJI[code][0], EMOJI[code][1], false);
        }
        return m;
      });
  }
  return parts.join('');
}

/** Превью без картинок: стикер → «Стикер «Привет!»», эмодзи-код → unicode (список чатов, уведомления). */
export function emojiPlain(text) {
  return String(text ?? '').replace(CODE_RE, (m, code) => (STICKERS[code] ? `Стикер «${STICKERS[code][0]}»` : EMOJI[code] ? (EMOJI[code][2] ?? EMOJI[code][0]) : m));
}
/** Набор для браузера (личные сообщения рисуют текст на клиенте). */
export const emojiClientSet = () => ({
  e: Object.fromEntries(Object.entries(EMOJI).map(([k, [l, c, u]]) => [k, [l, c, u]])),
  s: Object.fromEntries(Object.entries(STICKERS).map(([k, [l, c]]) => [k, [l, c]])),
  maxE: MAX_EMOJI_PER_POST, maxS: MAX_STICKERS_PER_POST,
});
