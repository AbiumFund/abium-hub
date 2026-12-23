import { isEn, pluralEn } from './i18n.js';
export { isEn };
export const ABM_DECIMALS = 8;
export const UNIT = 100_000_000;

export class HttpError extends Error {
  constructor(status, message, opts = {}) {
    super(message);
    this.status = status;
    this.expose = true;
    Object.assign(this, opts);
  }
}
export const badRequest = (m) => new HttpError(400, m);
export const forbidden = (m = 'Недостаточно прав') => new HttpError(403, m);
export const notFound = (m = 'Страница не найдена') => new HttpError(404, m);

export function formatAbm(units, { sign = false, digits = 8 } = {}) {
  const n = BigInt(units ?? 0);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const en = isEn();
  const whole = (abs / BigInt(UNIT)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  let frac = (abs % BigInt(UNIT)).toString().padStart(ABM_DECIMALS, '0').slice(0, digits).replace(/0+$/, '');
  const s = frac ? `${whole}${en ? '.' : ','}${frac}` : whole;
  return `${neg ? '−' : sign && n > 0n ? '+' : ''}${s}`;
}

export function parseAbm(input) {
  let s = String(input ?? '').trim().replace(/\s/g, '');
  s = s.includes('.') ? s.replace(/,/g, '') : s.replace(',', '.');
  if (!/^\d{1,11}(\.\d{1,8})?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const units = BigInt(w) * BigInt(UNIT) + BigInt(f.padEnd(ABM_DECIMALS, '0'));
  if (units > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(units);
}

const TRANSLIT = { а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'c',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya' };
export function slugify(text, max = 80) {
  const s = String(text).toLowerCase().split('').map((c) => TRANSLIT[c] ?? c).join('')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
  return s || 'topic';
}

const plural = (n, forms) => {
  if (isEn()) return pluralEn(n, forms);
  const [one, few, many] = forms;
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
};
export { plural };

export function timeAgo(ts, at = Date.now()) {
  if (!ts) return '—';
  const s = Math.max(0, Math.round((at - ts) / 1000));
  if (isEn()) {
    if (s < 45) return 'just now';
    const em = Math.round(s / 60), eh = Math.round(em / 60), ed = Math.round(eh / 24);
    if (em < 60) return `${em} min ago`;
    if (eh < 24) return `${eh} ${eh === 1 ? 'hour' : 'hours'} ago`;
    if (ed < 30) return `${ed} ${ed === 1 ? 'day' : 'days'} ago`;
    return formatDate(ts);
  }
  if (s < 45) return 'только что';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} ${plural(m, ['минуту', 'минуты', 'минут'])} назад`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ${plural(h, ['час', 'часа', 'часов'])} назад`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} ${plural(d, ['день', 'дня', 'дней'])} назад`;
  return formatDate(ts);
}

export function formatDate(ts, withTime = false) {
  if (!ts) return '—';
  return new Intl.DateTimeFormat(isEn() ? 'en-GB' : 'ru-RU', {
    day: 'numeric', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}), timeZone: 'Europe/Moscow',
  }).format(new Date(ts));
}

export function compactNumber(n) {
  return new Intl.NumberFormat(isEn() ? 'en-US' : 'ru-RU', { notation: 'compact', maximumFractionDigits: 1 }).format(n ?? 0);
}

export function paginate(total, page, perPage) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  const current = Math.min(Math.max(1, Number.parseInt(page, 10) || 1), pages);
  return { total, pages, current, perPage, offset: (current - 1) * perPage };
}

export function shortAddress(a) {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '';
}

export const XP_RULES = { thread: 0, reply: 0, like: 0 };
export function xpOf(user) {
  if (!user) return 0;
  const threads = Math.max(0, Number(user.thread_count) || 0);
  const replies = Math.max(0, (Number(user.post_count) || 0) - threads);
  const likes = Math.max(0, Number(user.reputation) || 0);
  return threads * XP_RULES.thread + replies * XP_RULES.reply + likes * XP_RULES.like;
}
export function xpBreakdown(user) {
  const threads = Math.max(0, Number(user?.thread_count) || 0);
  const replies = Math.max(0, (Number(user?.post_count) || 0) - threads);
  const likes = Math.max(0, Number(user?.reputation) || 0);
  return [
    { key: 'thread', label: 'Темы', count: threads, xp: threads * XP_RULES.thread },
    { key: 'reply', label: 'Ответы', count: replies, xp: replies * XP_RULES.reply },
    { key: 'like', label: 'Полученные лайки', count: likes, xp: likes * XP_RULES.like },
  ];
}

export const LEVELS = [{ min: 0, title: 'Новичок', color: '#8a94a8' }];
export function setLevels(levels, xp) {
  if (Array.isArray(levels) && levels.length) LEVELS.splice(0, LEVELS.length, ...levels);
  if (xp) Object.assign(XP_RULES, xp);
}
export function levelOf(rep, user = null) {
  if (user?.level_override) {
    return { index: user.level_override, title: user.custom_title || 'Профессионал', next: null, progress: 100, special: true, xp: xpOf(user), color: '#ffd36b' };
  }
  const xp = user ? xpOf(user) : Math.max(0, Number(rep) || 0);
  let idx = 0;
  LEVELS.forEach((l, i) => { if (xp >= l.min) idx = i; });
  const next = LEVELS[idx + 1];
  const cur = LEVELS[idx];
  return {
    index: idx + 1, title: cur.title, color: cur.color, xp, min: cur.min, next: next ?? null,
    toNext: next ? next.min - xp : 0,
    progress: next ? Math.max(0, Math.min(100, Math.round(((xp - cur.min) / (next.min - cur.min)) * 100))) : 100,
  };
}

export function staffRank(role, devRank) {
  if (role === 'admin') return 3;
  if (role === 'moderator') return Number(devRank) === 2 ? 2 : 1;
  return 0;
}
export function canActOn(actor, target) {
  if (!actor || !target) return false;
  if (actor.id === target.id) return true;
  const a = staffRank(actor.role, actor.dev_rank);
  const t = staffRank(target.role, target.dev_rank ?? target.author_dev_rank);
  return a > t;
}

export const ONLINE_MS = 3 * 60_000;
const isStaffUser = (u) => Boolean(u && (u.role === 'admin' || u.role === 'moderator'));
export function presenceOf(target, viewer = null, at = Date.now()) {
  if (!target || target.is_system) return null;
  const seen = Number(target.last_seen_at) || 0;
  const self = viewer && viewer.id === target.id;
  if (target.hide_online && !self && !isStaffUser(viewer)) return { online: false, hidden: true, text: 'был(а) недавно' };
  const online = Boolean(self || (seen && at - seen < ONLINE_MS));
  return { online, hidden: false, seen, text: online ? 'в сети' : seen ? `был(а) ${timeAgo(seen, at)}` : 'ещё не заходил(а)' };
}

export const clientIp = (req) => req.ip ?? req.socket?.remoteAddress ?? '';

export const loc = () => (isEn() ? 'en-GB' : 'ru-RU');
