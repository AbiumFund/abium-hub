// Справочные данные сайта в базе: правовые документы и реквизиты оператора, уровни и опыт,
// справочники (категории жалоб, типы и области тикетов).
// Начальные значения берутся из src/db/seed/content.json только для пустой базы — существующие записи
// никогда не перезаписываются. Править можно только из админ-панели (администратор + 2FA);
// каждая правка сохраняется в неизменяемой истории content_history и в журнале аудита.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { now } from '../db/index.js';
import { HttpError, setLevels } from '../lib/util.js';
import { setReportCategories } from './userReports.js';
import { setTicketDictionaries } from './tickets.js';
import { isEn, legalDocEn, legalEditionEn, translate } from '../lib/i18n.js';

const SEED_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../db/seed/content.json');
export const SEVERITIES = ['info', 'warn', 'mute', 'ban', 'perm'];
export const OPERATOR_FIELDS = [
  ['name', 'Как называть Администрацию в текстах'], ['legal', 'Полное наименование / ФИО правообладателя'],
  ['inn', 'ИНН'], ['ogrn', 'ОГРН / ОГРНИП'], ['address', 'Адрес'], ['email', 'Почта для обращений'],
  ['dpo', 'Ответственный за обработку персональных данных'],
];
export const DICTS = {
  'dict.report_categories': { title: 'Причины жалоб на участников', cols: ['key', 'label', 'icon'] },
  'dict.ticket_types': { title: 'Типы тикетов', cols: ['key', 'label', 'icon', 'color'] },
  'dict.ticket_areas': { title: 'Области тикетов', cols: ['key', 'label'] },
};

// ---------- Безопасный HTML для правовых текстов ----------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Оставляет только <b>, <i>, <code>, <br> и ссылки на свой сайт / https / якоря. Всё остальное экранируется. */
export function cleanHtml(input) {
  const s = String(input ?? '').replace(/&(?!(?:amp|lt|gt|quot|#\d+|nbsp|laquo|raquo|mdash|ndash);)/g, '&amp;');
  return s.split(/(<[^>]*>)/g).map((part) => {
    if (!part.startsWith('<')) return part.replace(/>/g, '&gt;');
    const m = part.match(/^<(\/?)(b|i|code|br)\s*\/?>$/i);
    if (m) return `<${m[1]}${m[2].toLowerCase()}>`;
    const a = part.match(/^<a\s+(?:class="accent"\s+)?href="((?:\/|#|https:\/\/)[^"<>\s]*)"(?:\s+class="accent")?\s*>$/i);
    if (a && !/^\/\//.test(a[1])) return `<a href="${a[1]}">`;
    if (/^<\/a>$/i.test(part)) return '</a>';
    return esc(part);
  }).join('');
}

// ---------- Текстовый формат редактора документа ----------
// ## id | Заголовок раздела
// > вступление (необязательно)
// - пункт
// - [warn] пункт с мерой
// - пункт || ст. 29 (ссылка на норму)
export function docToText(doc) {
  return doc.sections.map((s) => [
    `## ${s.id} | ${s.title}`,
    ...(s.intro ? [`> ${s.intro}`] : []),
    ...s.items.map((it) => {
      const item = typeof it === 'string' ? { t: it } : it;
      return `- ${item.sev ? `[${item.sev}] ` : ''}${item.t}${item.law ? ` || ${item.law}` : ''}`;
    }),
  ].join('\n')).join('\n\n');
}
export function textToSections(text) {
  const sections = [];
  const ids = new Set();
  String(text ?? '').replace(/\r/g, '').split('\n').forEach((raw, n) => {
    const line = raw.trim();
    if (!line) return;
    const where = `строка ${n + 1}`;
    if (line.startsWith('## ')) {
      const m = line.slice(3).match(/^([a-z0-9-]{1,40})\s*\|\s*(.{1,200})$/i);
      if (!m) throw new HttpError(400, `${where}: раздел пишется как «## id | Заголовок» (id — латиница, цифры, дефис)`);
      if (ids.has(m[1])) throw new HttpError(400, `${where}: раздел «${m[1]}» уже есть`);
      ids.add(m[1]);
      sections.push({ id: m[1], title: m[2].trim(), items: [] });
      return;
    }
    const cur = sections.at(-1);
    if (!cur) throw new HttpError(400, `${where}: текст до первого раздела «## id | Заголовок»`);
    if (line.startsWith('> ')) { cur.intro = cleanHtml(line.slice(2).trim()); return; }
    if (!line.startsWith('- ')) throw new HttpError(400, `${where}: пункт начинается с «- », вступление — с «> »`);
    let body = line.slice(2).trim();
    let sev = null, law = null;
    const sm = body.match(/^\[(\w+)\]\s*/);
    if (sm) {
      if (!SEVERITIES.includes(sm[1])) throw new HttpError(400, `${where}: мера [${sm[1]}] неизвестна (${SEVERITIES.join(', ')})`);
      sev = sm[1]; body = body.slice(sm[0].length);
    }
    const lm = body.lastIndexOf(' || ');
    if (lm > 0) { law = body.slice(lm + 4).trim().slice(0, 80); body = body.slice(0, lm).trim(); }
    if (!body || body.length > 3000) throw new HttpError(400, `${where}: пустой или слишком длинный пункт`);
    const t = cleanHtml(body);
    cur.items.push(sev || law ? { t, ...(sev ? { sev } : {}), ...(law ? { law } : {}) } : t);
  });
  if (!sections.length) throw new HttpError(400, 'В документе нет ни одного раздела');
  for (const s of sections) if (!s.items.length) throw new HttpError(400, `Раздел «${s.id}» без пунктов`);
  return sections;
}

const ICON_RE = /^[a-zA-Z]{1,24}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function createContent({ db, audit }) {
  // Начальное заполнение пустой базы
  const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
  const ins = db.prepare('INSERT OR IGNORE INTO content(key, value, updated_at) VALUES (?, ?, ?)');
  for (const [k, v] of Object.entries(seed)) ins.run(k, JSON.stringify(v), now());

  const cache = new Map();
  const get = (key) => {
    if (!cache.has(key)) { const r = db.get('SELECT value FROM content WHERE key = ?', key); cache.set(key, r ? JSON.parse(r.value) : null); }
    return cache.get(key);
  };
  let legalCache = {};

  function apply() {
    legalCache = {};
    setLevels(get('levels'), get('levels.xp_rules'));
    setReportCategories(get('dict.report_categories'));
    setTicketDictionaries(get('dict.ticket_types'), get('dict.ticket_areas'));
  }
  apply();

  /** Запись с историей и аудитом. Старое значение уходит в content_history. */
  function save(key, value, { actorId = null, ip = null } = {}) {
    const json = JSON.stringify(value);
    db.tx(() => {
      const old = db.get('SELECT value FROM content WHERE key = ?', key);
      if (old?.value === json) return;
      if (old) db.run('INSERT INTO content_history(key, value, changed_at, changed_by) VALUES (?, ?, ?, ?)', key, old.value, now(), actorId);
      db.run(`INSERT INTO content(key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`, key, json, now(), actorId);
    });
    cache.delete(key);
    apply();
    audit.log('admin.content_changed', { actorId, targetType: 'content', ip, meta: { key } });
  }

  // ---------- Правовые документы ----------
  function legal() {
    const L = isEn() ? 'en' : 'ru';
    if (legalCache[L]) return legalCache[L];
    const op = get('legal.operator') ?? {};
    // Незаполненный реквизит (пусто или заготовка «[ИНН]») не показываем: пункт с ним скрывается целиком.
    const has = (k) => typeof op[k] === 'string' && op[k].trim() !== '' && !/^\[.*\]$/.test(op[k].trim());
    const fill = (s) => (typeof s === 'string' ? s.replace(/\{\{operator\.(\w+)\}\}/g, (_, k) => esc(has(k) ? op[k] : '')) : s);
    const usable = (s) => typeof s !== 'string' || [...s.matchAll(/\{\{operator\.(\w+)\}\}/g)].every(([, k]) => has(k));
    // английская версия документа — из src/i18n/legal.en.json (правки в админке меняют только русскую)
    const docs = db.all("SELECT key FROM content WHERE key LIKE 'legal.doc.%'").map((r) => get(r.key))
      .map((d) => { const en = L === 'en' ? legalDocEn(d.slug) : null; return en ? { ...d, ...en, slug: d.slug, path: d.path, icon: d.icon, position: d.position } : d; })
      .sort((a, b) => a.position - b.position)
      .map((d) => ({
        ...d, lead: fill(d.lead),
        sections: d.sections
          .map((s) => ({ ...s, intro: usable(s.intro) ? fill(s.intro) : '', items: s.items.filter((it) => usable(typeof it === 'string' ? it : it.t)).map((it) => (typeof it === 'string' ? fill(it) : { ...it, t: fill(it.t) })) }))
          .filter((s) => s.items.length || s.intro),
      }));
    const hub = docs.find((d) => d.slug === 'legal');
    if (hub) hub.cards = docs.filter((d) => d !== hub).map((d) => ({ path: d.path, icon: d.icon, title: d.title, text: `${String(d.lead).replace(/<[^>]+>/g, '').split('. ')[0]}.` }));
    legalCache[L] = { edition: L === 'en' ? (legalEditionEn() ?? translate(get('legal.edition') ?? '')) : get('legal.edition'), list: docs, bySlug: Object.fromEntries(docs.map((d) => [d.slug, d])) };
    return legalCache[L];
  }
  const rawDoc = (slug) => get(`legal.doc.${slug}`);

  function saveDoc(slug, form, who) {
    const doc = rawDoc(slug);
    if (!doc) throw new HttpError(404, 'Документ не найден');
    const title = String(form.title ?? '').trim();
    const short = String(form.short ?? '').trim();
    if (title.length < 3 || title.length > 120) throw new HttpError(400, 'Заголовок: от 3 до 120 символов');
    if (short.length > 60) throw new HttpError(400, 'Короткое название: до 60 символов');
    const icon = String(form.icon ?? '').trim();
    if (icon && !ICON_RE.test(icon)) throw new HttpError(400, 'Иконка: латинское имя, например book');
    const lead = cleanHtml(String(form.lead ?? '').trim().slice(0, 3000));
    save(`legal.doc.${slug}`, { ...doc, title, short: short || doc.short, icon: icon || doc.icon, lead, sections: textToSections(form.body) }, who);
  }
  function saveOperator(form, who) {
    const op = {};
    for (const [k] of OPERATOR_FIELDS) {
      const v = String(form[k] ?? '').trim();
      if (v.length > 300) throw new HttpError(400, 'Реквизит длиннее 300 символов');
      if (k === 'name' && !v) throw new HttpError(400, 'Укажите, как называть Администрацию в текстах');
      op[k] = v;
    }
    save('legal.operator', op, who);
    const edition = String(form.edition ?? '').trim();
    if (edition.length < 4 || edition.length > 40) throw new HttpError(400, 'Дата редакции: например «18 декабря 2026 г.»');
    save('legal.edition', edition, who);
  }

  // ---------- Уровни ----------
  const levelsText = () => get('levels').map((l) => `${l.min} | ${l.title} | ${l.color}`).join('\n');
  function saveLevels(form, who) {
    const rows = String(form.levels ?? '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).map((line, i) => {
      const [min, title, color] = line.split('|').map((x) => x.trim());
      const m = Number(min);
      if (!Number.isInteger(m) || m < 0 || !title || title.length > 32 || !COLOR_RE.test(color ?? '')) {
        throw new HttpError(400, `Уровень ${i + 1}: формат «опыт | звание | #цвет», например «15 | Участник | #7aa2ff»`);
      }
      return { min: m, title, color };
    });
    if (rows.length < 2 || rows.length > 100) throw new HttpError(400, 'Нужно от 2 до 100 уровней');
    if (rows[0].min !== 0) throw new HttpError(400, 'Первый уровень начинается с 0 опыта');
    for (let i = 1; i < rows.length; i++) if (rows[i].min <= rows[i - 1].min) throw new HttpError(400, `Уровень ${i + 1}: опыт должен расти`);
    const xp = {};
    for (const k of ['thread', 'reply', 'like']) {
      const v = Number.parseInt(form[`xp_${k}`], 10);
      if (!Number.isInteger(v) || v < 0 || v > 1000) throw new HttpError(400, 'Опыт за действие: целое число от 0 до 1000');
      xp[k] = v;
    }
    save('levels', rows, who);
    save('levels.xp_rules', xp, who);
  }

  // ---------- Справочники ----------
  const dictText = (key) => get(key).map((r) => DICTS[key].cols.map((c) => r[c] ?? '').join(' | ')).join('\n');
  function saveDict(key, text, who) {
    const def = DICTS[key];
    if (!def) throw new HttpError(404, 'Справочник не найден');
    const old = new Set(get(key).map((r) => r.key));
    const seen = new Set();
    const rows = String(text ?? '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).map((line, i) => {
      const parts = line.split('|').map((x) => x.trim());
      const row = Object.fromEntries(def.cols.map((c, j) => [c, parts[j] ?? '']));
      if (!/^[a-z0-9_]{1,32}$/.test(row.key)) throw new HttpError(400, `Строка ${i + 1}: ключ — латиница, цифры и _`);
      if (seen.has(row.key)) throw new HttpError(400, `Строка ${i + 1}: ключ «${row.key}» повторяется`);
      seen.add(row.key);
      if (!row.label || row.label.length > 60) throw new HttpError(400, `Строка ${i + 1}: название до 60 символов`);
      if ('icon' in row && !ICON_RE.test(row.icon)) throw new HttpError(400, `Строка ${i + 1}: иконка — латинское имя`);
      if ('color' in row && !COLOR_RE.test(row.color)) throw new HttpError(400, `Строка ${i + 1}: цвет в формате #rrggbb`);
      return row;
    });
    // Ключи, на которые уже ссылаются жалобы и тикеты, удалять нельзя — только переименовывать.
    const missing = [...old].filter((k) => !seen.has(k));
    if (missing.length) throw new HttpError(400, `Нельзя удалить ключи: ${missing.join(', ')} — на них ссылаются записи. Можно изменить название.`);
    if (key === 'dict.report_categories' && !seen.has('other')) throw new HttpError(400, 'Нужна категория other');
    save(key, rows, who);
  }

  const history = (limit = 30) => db.all(`SELECT h.id, h.key, h.changed_at, u.username FROM content_history h
    LEFT JOIN users u ON u.id = h.changed_by ORDER BY h.id DESC LIMIT ?`, limit);

  return { get, legal, rawDoc, saveDoc, saveOperator, levelsText, saveLevels, dictText, saveDict, history, docToText };
}
