// Собирает все русские фразы сайта (шаблоны, сервер, браузерные скрипты) и сверяет их с переводом.
// Запуск: node scripts/i18n-extract.mjs            — список фраз без перевода
//         node scripts/i18n-extract.mjs --json f   — записать недостающие в файл (ключ → "")
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CYR = /[А-Яа-яЁё]/;
const norm = (s) => s.replace(/\s+/g, ' ').trim();

/** Строковые литералы JS-кода (без комментариев). Шаблонные строки: ${...} → {}. */
export function jsStrings(code) {
  const out = [];
  let i = 0, prev = '';
  const n = code.length;
  while (i < n) {
    const c = code[i], d = code[i + 1];
    if (c === '/' && d === '/') { while (i < n && code[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = code.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1, s = '';
      while (j < n && code[j] !== c) { if (code[j] === '\\') { s += code[j + 1] === 'n' ? '\n' : code[j + 1]; j += 2; } else s += code[j++]; }
      out.push(s); i = j + 1; prev = 'str'; continue;
    }
    if (c === '`') {
      let j = i + 1, s = '';
      while (j < n && code[j] !== '`') {
        if (code[j] === '\\') { s += code[j + 1]; j += 2; continue; }
        if (code[j] === '$' && code[j + 1] === '{') {
          let depth = 1, k = j + 2; const start = k;
          while (k < n && depth) {
            const ch = code[k];
            if (ch === '`' || ch === "'" || ch === '"') { // вложенные строки
              const q = ch; k++;
              while (k < n && code[k] !== q) { if (code[k] === '\\') k++; k++; }
            } else if (ch === '{') depth++; else if (ch === '}') depth--;
            k++;
          }
          out.push(...jsStrings(code.slice(start, k - 1)));
          s += '{}'; j = k; continue;
        }
        s += code[j++];
      }
      out.push(s); i = j + 1; prev = 'str'; continue;
    }
    if (c === '/' && /[(,=:[!&|?{};+\-*%<>~^]$|^$|return$|typeof$/.test(prev.trim() ? prev : '')) {
      // регулярное выражение
      let j = i + 1, cls = false;
      while (j < n && (code[j] !== '/' || cls) && code[j] !== '\n') { if (code[j] === '\\') j++; else if (code[j] === '[') cls = true; else if (code[j] === ']') cls = false; j++; }
      i = j + 1; prev = 're'; continue;
    }
    if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? (/[\w$]/.test(prev.slice(-1)) ? prev + c : c) : c;
    i++;
  }
  return out;
}

/** Фразы шаблона EJS: текст между тегами и атрибуты; вставки <%= %> → {}; строки внутри <% %>. */
export function ejsStrings(src) {
  const out = [];
  const code = [];
  const html = src.replace(/<%[#]([\s\S]*?)%>/g, '').replace(/<%([=-]?)([\s\S]*?)%>/g, (m, kind, body) => {
    code.push(body);
    return kind === '=' ? '\u0001' : kind === '-' ? '\u0002' : '\u0003';
  });
  for (const body of code) out.push(...jsStrings(body));
  // текст между тегами
  const noScript = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, (m) => { out.push(...jsStrings(m.replace(/^<[^>]*>|<\/[^>]*>$/g, ''))); return '\u0002'; });
  for (const t of noScript.split(/<[^>]*>|\u0002|\u0003/)) out.push(t.replace(/\u0001/g, '{}'));
  for (const m of noScript.matchAll(/\s(?:placeholder|title|aria-label|alt|value|content|data-confirm|data-[\w-]+)="([^"]*)"/g)) out.push(m[1].replace(/[\u0001\u0002\u0003]/g, '{}'));
  return out;
}

function walk(dir, ext) {
  const r = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) r.push(...walk(p, ext)); else if (ext.some((x) => p.endsWith(x))) r.push(p);
  }
  return r;
}

export function collect() {
  const found = new Map(); // фраза → файлы
  const add = (s, f) => {
    for (const part of String(s).split(/\n{2,}/)) {
      const k = norm(part);
      if (!CYR.test(k) || k.length > 600) continue;
      if (!found.has(k)) found.set(k, new Set());
      found.get(k).add(path.relative(ROOT, f));
    }
  };
  for (const f of walk(path.join(ROOT, 'views'), ['.ejs'])) for (const s of ejsStrings(fs.readFileSync(f, 'utf8'))) add(s, f);
  for (const f of [...walk(path.join(ROOT, 'src'), ['.js']), ...walk(path.join(ROOT, 'public/js'), ['.js'])]) {
    // тексты Telegram-бота переведены в нём самом (ru/en), словарь сайта им не нужен
    if (f.includes('/i18n/') || /services\/telegram(Texts)?\.js$/.test(f)) continue;
    for (const s of jsStrings(fs.readFileSync(f, 'utf8'))) add(s, f);
  }
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found = collect();
  const dict = {};
  for (const f of fs.readdirSync(path.join(ROOT, 'src/i18n')).filter((x) => /^en.*\.json$/.test(x))) Object.assign(dict, JSON.parse(fs.readFileSync(path.join(ROOT, 'src/i18n', f), 'utf8')));
  const missing = [...found.keys()].filter((k) => !(k in dict));
  const i = process.argv.indexOf('--json');
  if (i > 0) {
    const byFile = {};
    for (const k of missing) { const f = [...found.get(k)][0]; (byFile[f] ??= []).push(k); }
    fs.writeFileSync(process.argv[i + 1], JSON.stringify(byFile, null, 1));
  }
  console.log(`фраз: ${found.size}, без перевода: ${missing.length}`);
  if (i < 0) for (const k of missing.slice(0, 50)) console.log(' ', k);
}
