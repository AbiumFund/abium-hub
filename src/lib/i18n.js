// Английская версия сайта. Исходные тексты остаются русскими (шаблоны, сервер, скрипты);
// при языке en готовый HTML, JSON-ответы и браузерные скрипты переводятся по словарю src/i18n/en*.json.
// Ключ словаря — русская фраза как в коде, вставки (${...}, <%= ... %>) записаны как {}.
// Пользовательский контент (посты, сообщения, названия тем) не переводится: элементы с data-noi18n
// или классом md пропускаются, а словарь срабатывает только на целую фразу интерфейса.
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { renderMarkdown, plainExcerpt } from './markdown.js';

export const LANGS = ['ru', 'en'];
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'i18n');
const als = new AsyncLocalStorage();

/** Язык текущего запроса (ru по умолчанию). */
export const lang = () => als.getStore()?.lang ?? 'ru';
export const isEn = () => lang() === 'en';
export const runWithLang = (l, fn) => als.run({ lang: LANGS.includes(l) ? l : 'ru' }, fn);

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const CYR = /[А-Яа-яЁё]/;
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let exact = new Map();
let patterns = [];
let legalEn = {};
let postBodies = new Map(); // текст русского поста (без разметки) → HTML английской версии

/** Загрузка словаря (при старте и в тестах). */
export function loadDictionary(dir = DIR) {
  exact = new Map();
  const pats = [];
  if (!fs.existsSync(dir)) return;
  const add = (k, v) => {
    k = norm(k); if (!k || !CYR.test(k) || typeof v !== 'string' || !v) return;
    if (k.includes('{}')) {
      const parts = k.split('{}');
      const cyr = parts.join('').replace(/[^А-Яа-яЁё]/g, '').length;
      const lit = parts.join('').replace(/[\s\d{}]/g, '').length;
      if (cyr < 2) return;
      // короткий шаблон («до {}») подставляет только числа, чтобы не задеть чужой текст
      const numOnly = lit < 4;
      // вставка в кавычках или после @/#/№ — имя или чужой текст, остальные вставки должны перевестись целиком
      const free = parts.slice(0, -1).map((x, i) => /[«“"@#№]$/.test(x) || /^[»”"]/.test(parts[i + 1]));
      pats.push({ re: new RegExp(`^${parts.map(reEsc).join(numOnly ? '([\\d\\s.,:$+−\\-%]*?)' : '(.*?)')}$`, 's'), v, lit, free });
    } else if (!exact.has(k)) {
      exact.set(k, v);
      const pm = k.match(/^\((.+)\)$/), pv = v.match(/^\((.+)\)$/);
      if (pm && pv && !exact.has(pm[1])) exact.set(pm[1], pv[1]);
    }
  };
  for (const f of fs.readdirSync(dir).filter((x) => /^en.*\.json$/.test(x)).sort()) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const [k, v] of Object.entries(d)) {
      add(k, v);
      // фразы с HTML-тегами в HTML разбиваются на части — добавляем части попарно
      if (/<[^>]+>/.test(k) && typeof v === 'string') {
        const a = k.split(/<[^>]+>/), b = v.split(/<[^>]+>/);
        if (a.length === b.length) a.forEach((x, i) => add(x, b[i]));
        const attr = (x) => [...x.matchAll(/\s(?:title|aria-label|placeholder|data-confirm|alt)="([^"]*)"/g)].map((m) => m[1]);
        const aa = attr(k), bb = attr(v);
        if (aa.length === bb.length) aa.forEach((x, i) => add(x, bb[i]));
      }
    }
  }
  patterns = pats.sort((x, y) => y.lit - x.lit);
  const lp = path.join(dir, 'legal.en.json');
  legalEn = fs.existsSync(lp) ? JSON.parse(fs.readFileSync(lp, 'utf8')) : {};
  // официальные посты: заголовок, тело и отрывки (профиль, описание страницы) — по точному русскому тексту
  postBodies = new Map();
  const pp = path.join(dir, 'posts.en.json');
  const posts = fs.existsSync(pp) ? JSON.parse(fs.readFileSync(pp, 'utf8')).posts ?? [] : [];
  const snip = (md) => String(md).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#>*_`~|-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  for (const x of posts) {
    if (x.title && x.title_en) exact.set(norm(x.title), x.title_en);
    if (!x.body || !x.body_en) continue;
    postBodies.set(htmlPlain(renderMarkdown(x.body)), renderMarkdown(x.body_en));
    for (const n of [160, 180]) exact.set(norm(plainExcerpt(x.body, n)), plainExcerpt(x.body_en, n));
    exact.set(norm(snip(x.body)), snip(x.body_en));
  }
}
const htmlPlain = (h) => decode(String(h).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

export const legalDocEn = (slug) => legalEn.docs?.[slug] ?? null;
export const legalEditionEn = () => legalEn.edition ?? null;

/** Перевод одной фразы на en (без учёта языка запроса). Непереведённое возвращается как есть. */
export function translate(s, depth = 0) {
  if (typeof s !== 'string' || !CYR.test(s)) return s;
  const lead = s.match(/^\s*/)[0], trail = s.slice(lead.length).match(/\s*$/)[0];
  const k = norm(s);
  let out = exact.get(k);
  if (out === undefined) {
    for (const p of patterns) {
      const m = k.match(p.re);
      if (!m) continue;
      const caps = m.slice(1).map((c) => (depth < 2 ? translate(c, depth + 1) : c));
      if (caps.some((c, ci) => !p.free[ci] && CYR.test(c))) continue;
      let i = 0;
      out = p.v.replace(/\{(\d?)\}/g, (_, n) => caps[n === '' ? i++ : Number(n)] ?? '');
      break;
    }
  }
  if (out === undefined) out = fallback(k, depth);
  return out === undefined ? s : lead + out + trail;
}

const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
const UNITS = [[/(\d)\s?ч\.?(?![А-Яа-яЁё])/g, '$1 h'], [/(\d)\s?дн\.?(?![А-Яа-яЁё])/g, '$1 d'], [/(\d)\s?мин\.?(?![А-Яа-яЁё])/g, '$1 min'], [/(\d)\s?сек\.?(?![А-Яа-яЁё])/g, '$1 s'],
  [/(\d)\s?МБ(?![А-Яа-яЁё])/g, '$1 MB'], [/(\d)\s?КБ(?![А-Яа-яЁё])/g, '$1 KB'], [/(\d)\s?млн(?![А-Яа-яЁё])/g, '$1 M'], [/(\d)\s?тыс\.?(?![А-Яа-яЁё])/g, '$1 K'],
  [/№\s?(\d)/g, '#$1'], [/(\d+)-ФЗ/g, '$1-FZ'], [/ГК РФ/g, 'Civil Code of the RF'], [/НК РФ/g, 'Tax Code of the RF'], [/КоАП РФ/g, 'Code of Administrative Offences of the RF'], [/УК РФ/g, 'Criminal Code of the RF'],
  [/(?<![А-Яа-яЁё])ст\.\s?(\d)/g, 'art. $1'], [/(?<![А-Яа-яЁё])пп?\.\s?(\d)/g, 'cl. $1'], [/(?<![А-Яа-яЁё])ч\.\s?(\d)/g, 'part $1'], [/(\d)\s?г\.(?![А-Яа-яЁё])/g, '$1']];

/** Запасные правила: другой регистр первой буквы, единицы измерения, фраза из частей («A · B», «A — B», «A: B»). */
function fallback(k, depth) {
  // регистр первой буквы
  const lower = k.charAt(0).toLowerCase() + k.slice(1);
  if (lower !== k && exact.has(lower)) return cap(exact.get(lower));
  const upper = cap(k);
  if (upper !== k && exact.has(upper)) { const v = exact.get(upper); return v.charAt(0).toLowerCase() + v.slice(1); }
  if (lower !== k && depth < 3) { const r = translate(lower, depth + 1); if (r !== lower) return cap(r); }
  // знаки в начале и в конце
  const m = k.match(/^([\s·,]*)(.*?)([\s:.!?…·,]+)?$/);
  if (m && (m[1] || m[3]) && m[2] && CYR.test(m[2])) { const r = translate(m[2], depth + 1); if (r !== m[2]) return m[1] + r + (m[3] ?? ''); }
  // заголовок вкладки «Страница — Abium Hub»
  const sfx = k.match(/^(.+?)( — Abium Hub)$/);
  if (sfx && CYR.test(sfx[1])) { const r = translate(sfx[1], depth + 1); if (r !== sfx[1]) return r + sfx[2]; }
  // короткие предлоги перед датой или числом: «с 19 Dec 2026»
  const pm = k.match(/^(с|от|до|за|в)\s+([^А-Яа-яЁё]+)$/);
  if (pm) return `${{ с: 'since', от: 'from', до: 'until', за: 'in', в: 'at' }[pm[1]]} ${pm[2]}`;
  // единицы и номера законов
  let u = k;
  for (const [re, to] of UNITS) u = u.replace(re, to);
  if (u !== k && !CYR.test(u)) return u;
  if (depth > 3) return undefined;
  // по частям: каждая русская часть должна перевестись (или быть названием в «кавычках»)
  const parts = k.split(/( · | — | – |: |; | \(|\)$|«[^«»]*»)/);
  if (parts.length < 2) return u !== k && exact.has(u) ? exact.get(u) : undefined;
  let ok = true;
  const out = parts.map((p, i) => {
    if (i % 2 === 1) {
      const q = p.match(/^«([^«»]*)»$/);
      if (q) { const r = translate(q[1], depth + 1); return r !== q[1] ? `“${r}”` : p; }
      return p;
    }
    if (!CYR.test(p)) return p;
    let r = translate(p, depth + 1);
    if (r === p) { let w = p; for (const [re, to] of UNITS) w = w.replace(re, to); if (!CYR.test(w)) r = w; }
    if (r === p) ok = false;
    return r;
  }).join('');
  return ok ? out : undefined;
}

/** Перевод по языку запроса: t('Форум'). */
export const t = (s) => (isEn() ? translate(s) : s);

/** Множественное число: ru — три формы, en — по словарю «ответ|ответа|ответов» → «reply|replies». */
export function pluralEn(n, forms) {
  const v = exact.get(forms.join('|'));
  const [one, many] = v ? v.split('|') : [translate(forms[0]), translate(forms[2])];
  return Math.abs(n) === 1 ? one : (many ?? one);
}

// ---------- HTML ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: '\u00a0', laquo: '«', raquo: '»', mdash: '—', ndash: '–', hellip: '…' };
const decode = (s) => s.replace(/&(#\d+|#x[\da-f]+|[a-z]+\d*);/gi, (m, e) => {
  if (ENT[e] !== undefined) return ENT[e];
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return m;
});
const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => escText(s).replace(/"/g, '&quot;');
let missed = null;
const trText = (raw) => {
  if (!CYR.test(raw)) return raw;
  const d = decode(raw);
  const r = translate(d);
  if (r === d && missed) missed.push(norm(d));
  return r === d ? raw : escText(r);
};

const ATTRS = /(\s(?:placeholder|title|aria-label|alt|data-confirm|data-label|data-ok|data-err|data-text|data-title|data-hint|data-empty)=)"([^"]*)"/gi;
const SKIP_TAGS = new Set(['textarea', 'pre', 'code', 'template']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

function trTag(tag) {
  if (!CYR.test(tag)) return tag;
  let out = tag.replace(ATTRS, (m, a, v) => {
    if (!CYR.test(v)) return m;
    const d = decode(v), r = translate(d);
    if (r === d && missed) missed.push(`[${a.trim()}] ${norm(d)}`);
    return r === d ? m : `${a}"${escAttr(r)}"`;
  });
  // value переводим только у кнопок; у полей ввода value — данные пользователя
  if (/^<input\b/i.test(out) && /\stype="(submit|button|reset)"/i.test(out)) {
    out = out.replace(/(\svalue=)"([^"]*)"/i, (m, a, v) => (CYR.test(v) ? `${a}"${escAttr(translate(decode(v)))}"` : m));
  }
  if (/^<meta\b/i.test(out) && /\s(name|property)="(description|og:description|og:title|twitter:\w+)"/i.test(out)) {
    out = out.replace(/(\scontent=)"([^"]*)"/i, (m, a, v) => (CYR.test(v) ? `${a}"${escAttr(translate(decode(v)))}"` : m));
  }
  return out;
}

/** Перевод готовой HTML-страницы на английский. collect — массив для фраз, оставшихся без перевода (проверка). */
export function translateHtml(html, collect = null) {
  missed = collect;
  let out = '';
  let i = 0;
  const skip = []; // стек пропускаемых элементов: { tag, depth }
  const re = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<\/?([a-zA-Z][\w-]*)\b[^>]*>/g;
  let m;
  while ((m = re.exec(html))) {
    const text = html.slice(i, m.index);
    out += skip.length ? text : trText(text);
    const tok = m[0];
    i = m.index + tok.length;
    if (tok.startsWith('<!--')) { out += tok; continue; }
    if (m[1]) { // script / style
      if (m[1].toLowerCase() === 'script' && !skip.length && CYR.test(tok) && !/type="importmap"/.test(tok)) {
        const open = tok.match(/^<script\b[^>]*>/i)[0];
        out += open + translateJs(tok.slice(open.length, tok.length - '</script>'.length)) + '</script>';
      } else out += tok;
      continue;
    }
    const name = m[2].toLowerCase();
    const closing = tok[1] === '/';
    if (skip.length) {
      const top = skip[skip.length - 1];
      if (name === top.tag && !VOID.has(name) && !tok.endsWith('/>')) {
        if (closing && top.depth === 1 && top.md) {
          // официальный пост с готовым английским текстом
          const en = postBodies.get(htmlPlain(out.slice(top.start)));
          if (en) out = out.slice(0, top.start) + en;
        }
        if (closing) { if (--top.depth === 0) skip.pop(); } else top.depth++;
      }
      out += tok;
      continue;
    }
    if (!closing && !VOID.has(name) && (SKIP_TAGS.has(name) || /\sdata-noi18n\b/.test(tok) || /\sclass="(?:[^"]*\s)?md(?:\s[^"]*)?"/.test(tok))) {
      out += trTag(tok);
      skip.push({ tag: name, depth: 1, md: /\sclass="(?:[^"]*\s)?md(?:\s[^"]*)?"/.test(tok) && postBodies.size > 0, start: out.length });
      continue;
    }
    out += closing ? tok : trTag(tok);
  }
  const rest = html.slice(i);
  const res = out + (skip.length ? rest : trText(rest));
  missed = null;
  return res;
}

// ---------- JS ----------
/** Перевод строковых литералов в JS-коде (браузерные скрипты, встроенные <script>). */
export function translateJs(code) {
  let out = '';
  let i = 0, last = 0, prev = '';
  const n = code.length;
  const flush = (to) => { out += code.slice(last, to); };
  while (i < n) {
    const c = code[i], d = code[i + 1];
    if (c === '/' && d === '/') { while (i < n && code[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = code.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && code[j] !== c && code[j] !== '\n') { if (code[j] === '\\') j++; j++; }
      const raw = code.slice(i + 1, j);
      if (CYR.test(raw)) {
        const val = raw.replace(/\\(u\{?[\da-fA-F]+\}?|x[\da-fA-F]{2}|.)/g, (mm, e) => (e === 'n' ? '\n' : e[0] === 'u' || e[0] === 'x' ? mm : e));
        const r = translate(val);
        if (r !== val) {
          flush(i);
          out += c + r.replace(/\\/g, '\\\\').replace(new RegExp(c, 'g'), `\\${c}`).replace(/\n/g, '\\n') + c;
          last = j + 1;
        }
      }
      i = j + 1; prev = 's'; continue;
    }
    if (c === '`') {
      // шаблонная строка: текст между ${...} переводится целиком, вставки сохраняются по порядку
      let j = i + 1;
      const lits = [], exprs = [];
      let s = '';
      while (j < n && code[j] !== '`') {
        if (code[j] === '\\') { s += code[j] + code[j + 1]; j += 2; continue; }
        if (code[j] === '$' && code[j + 1] === '{') {
          let depth = 1, k = j + 2;
          while (k < n && depth) {
            const ch = code[k];
            if (ch === '`') { // вложенная шаблонная строка
              k++; while (k < n && code[k] !== '`') { if (code[k] === '\\') k++; k++; }
            } else if (ch === "'" || ch === '"') {
              const q = ch; k++; while (k < n && code[k] !== q) { if (code[k] === '\\') k++; k++; }
            } else if (ch === '{') depth++; else if (ch === '}') depth--;
            k++;
          }
          lits.push(s); s = '';
          exprs.push(translateJs(code.slice(j + 2, k - 1)));
          j = k; continue;
        }
        s += code[j++];
      }
      lits.push(s);
      const key = lits.join('{}');
      if (CYR.test(code.slice(i, j))) {
        const r = CYR.test(key) ? translate(key) : key;
        let body;
        if (r !== key) {
          let x = 0;
          body = r.replace(/`/g, '\\`').replace(/\$\{/g, '\\${').replace(/\{(\d?)\}/g, (_, nn) => `\${${exprs[nn === '' ? x++ : Number(nn)] ?? ''}}`);
        } else body = lits.map((l, idx) => l + (idx < exprs.length ? `\${${exprs[idx]}}` : '')).join('');
        flush(i);
        out += '`' + body + '`';
        last = j + 1;
      }
      i = j + 1; prev = 's'; continue;
    }
    if (c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /^(return|typeof|case|in|of)$/.test(prev))) {
      let j = i + 1, cls = false;
      while (j < n && (code[j] !== '/' || cls) && code[j] !== '\n') { if (code[j] === '\\') j++; else if (code[j] === '[') cls = true; else if (code[j] === ']') cls = false; j++; }
      i = j + 1; prev = 'r'; continue;
    }
    if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? (/^[\w$]+$/.test(prev) ? prev + c : c) : c;
    i++;
  }
  flush(n);
  return out;
}

/** Перевод строк в JSON-ответе: только служебные поля (сообщения об ошибках и подписи), не данные. */
const JSON_KEYS = new Set(['error', 'message', 'hint', 'label', 'reason', 'statusLabel', 'status_label', 'text_label', 'warning', 'note']);
export function translateJson(v, key = '') {
  if (typeof v === 'string') return JSON_KEYS.has(key) ? translate(v) : v;
  if (Array.isArray(v)) return v.map((x) => translateJson(x, key));
  if (v && typeof v === 'object') {
    if (key === 'fields') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, translate(x)]));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, translateJson(x, k)]));
  }
  return v;
}

/** Язык запроса: cookie lang, иначе язык браузера (ru/uk/be/kk → ru, остальные → en). */
export function detectLang(req) {
  const c = req.cookies?.lang;
  if (LANGS.includes(c)) return c;
  // первый язык браузера: русский и соседние — ru, другой конкретный язык — en; «*» и пусто — ru
  const first = String(req.get?.('accept-language') ?? '').toLowerCase().trim().split(/[,;]/)[0].trim();
  if (!/^[a-z]{2,3}(-|$)/.test(first)) return 'ru';
  return /^(ru|uk|be|kk)\b/.test(first) ? 'ru' : 'en';
}

loadDictionary();
