import { applyEmoji } from './emoji.js';
import { Marked } from 'marked';
import sanitizeHtml from 'sanitize-html';

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const marked = new Marked({ gfm: true, breaks: true });
// Сырой HTML пользователя не исполняется, а показывается как текст.
marked.use({ renderer: { html: ({ text }) => esc(text) } });
// Жирный и курсив «как пишут люди»: строгий CommonMark не выделяет «** текст **» (пробел у звёздочек)
// и «слово**"цитата"**» (кавычка рядом со звёздочками). Разбираем такие случаи сами — в пределах одной строки.
const looseEmphasis = (name, marker, tag) => ({
  name,
  level: 'inline',
  start(src) { const i = src.indexOf(marker); return i < 0 ? undefined : i; },
  tokenizer(src) {
    const m = marker === '**'
      ? /^\*\*(?!\*)[ \t]*([^\n]*?[^\s*])[ \t]*\*\*(?!\*)/.exec(src)
      : /^__(?!_)[ \t]*([^\n]*?[^\s_])[ \t]*__(?!_)/.exec(src);
    if (!m) return undefined;
    return { type: name, raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
  },
  renderer(token) { return `<${tag}>${this.parser.parseInline(token.tokens)}</${tag}>`; },
});
marked.use({ extensions: [looseEmphasis('looseStrong', '**', 'strong')] });

/**
 * Markdown → безопасный HTML. Сырые HTML-теги пользователя выводятся как текст,
 * затем результат проходит белый список sanitize-html (вторая линия защиты от XSS).
 */
export function renderMarkdown(md) {
  let html = marked.parse(String(md));
  // @упоминания → ссылки на профили
  html = html.replace(/(^|[\s>(])@([a-zA-Z0-9_]{3,24})\b/g, '$1<a class="mention" href="/u/$2">@$2</a>');
  html = sanitizeHtml(html, {
    allowedTags: ['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'h3', 'h4', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span'],
    allowedAttributes: { a: ['href', 'class', 'title', 'rel', 'target'], code: ['class'], span: ['class'], th: ['align'], td: ['align'] },
    allowedClasses: { a: ['mention'], code: [/^language-[a-z0-9-]+$/] },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    transformTags: {
      h1: 'h3', h2: 'h3', h5: 'h4', h6: 'h4',
      a: (tag, attribs) => {
        const external = /^https?:\/\//i.test(attribs.href ?? '');
        return { tagName: 'a', attribs: { ...attribs, ...(external ? { rel: 'nofollow noopener noreferrer ugc', target: '_blank' } : {}) } };
      },
    },
    allowedSchemesAppliedToAttributes: ['href'],
  });
  // Анимированные эмодзи и стикеры из своего набора — после очистки, только в тексте (DEV-17)
  return applyEmoji(html);
}

/** Упомянутые логины в тексте поста. */
export function extractMentions(md) {
  const set = new Set();
  for (const m of String(md).matchAll(/(?:^|[\s(])@([a-zA-Z0-9_]{3,24})\b/g)) set.add(m[1].toLowerCase());
  return [...set].slice(0, 10);
}

export function plainExcerpt(md, len = 180) {
  const t = String(md).replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`~\[\]()!-]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > len ? `${t.slice(0, len).trimEnd()}…` : t;
}
