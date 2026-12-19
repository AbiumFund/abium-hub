import { createRequire } from 'node:module';
/** Хелперы для шаблонов: иконки (stroke-SVG в стиле lucide), аватары, бейджи. Всё, что попадает в HTML, экранируется. */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const P = {
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  megaphone: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
  coin: '<circle cx="12" cy="12" r="9"/><path d="M14.8 9A2.5 2.5 0 0 0 12.5 7.5h-1.2a2.3 2.3 0 0 0 0 4.5h1.4a2.3 2.3 0 0 1 0 4.5h-1.4A2.5 2.5 0 0 1 9 15"/><path d="M12 6v1.5M12 16.5V18"/>',
  server: '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15v2M11 11v6M15 7v10M19 12v5"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
  trendingUp: '<path d="m22 7-8.5 8.5-5-5L2 17"/><path d="M16 7h6v6"/>',
  paperclip: '<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>',
  code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
  bulb: '<path d="M9 18h6M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0 0 12 2z"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  shieldCheck: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  coffee: '<path d="M17 8h1a4 4 0 1 1 0 8h-1M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V8zM6 2v2M10 2v2M14 2v2"/>',
  star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15z"/><path d="M20 17v5H6.5a2.5 2.5 0 0 1 0-5"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a7 7 0 0 1 16 0v1"/>',
  wallet: '<path d="M20 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-4a2 2 0 0 0 0 4h4v4a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  heart: '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7z"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
  bellOff: '<path d="M13.7 21a2 2 0 0 1-3.4 0M18.6 13A17 17 0 0 1 18 8M6.3 6.3A6 6 0 0 0 6 8c0 7-3 9-3 9h14M18 8a6 6 0 0 0-9.3-5M2 2l20 20"/>',
  arrowDown: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7"/>',
  edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4z"/>',
  trash: '<path d="M3 6h18M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
  pin: '<path d="M12 17v5M9 10.8V4h6v6.8l3 3.2v2H6v-2z"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  unlock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  reply: '<path d="m9 17-5-5 5-5M20 18v-2a4 4 0 0 0-4-4H4"/>',
  arrowRight: '<path d="M5 12h14M12 5l7 7-7 7"/>',
  arrowUpRight: '<path d="M7 17 17 7M7 7h10v10"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/>',
  send: '<path d="m22 2-7 20-4-9-9-4zM22 2 11 13"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.7V17c0 .6-.5 1-1 1.2C7.8 18.8 7 20.2 7 22M14 14.7V17c0 .6.5 1 1 1.2 1.2.6 2 2 2 3.8M18 2H6v7a6 6 0 0 0 12 0z"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M16 13H8M16 17H8M10 9H8"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
  refresh: '<path d="M21 12a9 9 0 0 0-9-9 9.8 9.8 0 0 0-6.7 2.7L3 8M3 3v5h5M3 12a9 9 0 0 0 9 9 9.8 9.8 0 0 0 6.7-2.7L21 16M21 21v-5h-5"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  sparkles: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3z"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>',
  network: '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3M12 12V8"/>',
  boxes: '<path d="M2.97 12.92A2 2 0 0 0 2 14.63v3.24a2 2 0 0 0 .97 1.71l3 1.8a2 2 0 0 0 2.06 0L12 19v-5.5l-5-3-4.03 2.42zM7 16.5l-4.74-2.85M7 16.5l5-3M7 16.5v5.17M12 13.5V19l3.97 2.38a2 2 0 0 0 2.06 0l3-1.8a2 2 0 0 0 .97-1.71v-3.24a2 2 0 0 0-.97-1.71L17 10.5l-5 3zM17 16.5l-5-3M17 16.5l4.74-2.85M17 16.5v5.17M7.97 4.42A2 2 0 0 0 7 6.13v4.37l5 3 5-3V6.13a2 2 0 0 0-.97-1.71l-3-1.8a2 2 0 0 0-2.06 0l-3 1.8zM12 8 7.26 5.15M12 8l4.74-2.85M12 13.5V8"/>',
  tag: '<path d="M12 2H2v10l9.3 9.3a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z"/><path d="M7 7h.01"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
  crown: '<path d="m2 8 4 10h12l4-10-6 4-4-7-4 7z"/>',
  chatPlus: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6M9 10h6"/>',
  doorOut: '<path d="M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5M10 17l5-5-5-5M15 12H3"/>',
  play: '<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
  eyeOff: '<path d="M9.9 4.2A10 10 0 0 1 12 4c7 0 10 8 10 8a17 17 0 0 1-2.2 3.4M6.6 6.6A17 17 0 0 0 2 12s3 8 10 8a10 10 0 0 0 5.4-1.6M2 2l20 20M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
};

export function icon(name, size = 18, cls = '') {
  return `<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] ?? P.chat}</svg>`;
}

// Анимированный логотип Abium для официальных аккаунтов без своего фото
let logoSeq = 0;
// У каждого логотипа свой id градиента: при общем id браузер теряет градиент, если первый логотип на странице скрыт, и буква «A» пропадает.
const officialLogo = () => { const g = `offg${++logoSeq}`; return OFFICIAL_LOGO.replaceAll('id="offg"', `id="${g}"`).replaceAll('url(#offg)', `url(#${g})`); };
const OFFICIAL_LOGO = `<svg class="off-logo" viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="offg" x1="10" y1="6" x2="54" y2="58" gradientUnits="userSpaceOnUse"><stop stop-color="#E8ECF4"/><stop offset=".5" stop-color="#8FB0FF"/><stop offset="1" stop-color="#5B8CFF"/></linearGradient></defs><rect width="64" height="64" fill="#0f1a2e"/><g class="off-orbit"><circle cx="32" cy="32" r="25" fill="none" stroke="#8FB0FF" stroke-opacity=".25" stroke-dasharray="2 5"/><circle cx="32" cy="7" r="2.2" fill="#f2a5b8"/></g><path class="off-a" d="M32 15 19 48M32 15l13 33M24 37h16" stroke="url(#offg)" stroke-width="5" stroke-linecap="round" fill="none"/><circle class="off-n off-n1" cx="32" cy="15" r="5" fill="#E8ECF4"/><circle class="off-n off-n2" cx="19" cy="48" r="5" fill="#5B8CFF"/><circle class="off-n off-n3" cx="45" cy="48" r="5" fill="#5B8CFF"/></svg>`;

/** Галочка верифицированного аккаунта — как в Telegram: синяя «розетка» с белой галочкой рядом с ником. */
const VERIFIED_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#3e9cf5" d="M12 1.6l2.4 1.8 3-.2 1 2.8 2.6 1.6-.6 2.9L21.9 13l-1.9 2.3.1 3-2.8 1-1.6 2.6-2.9-.6L12 22.4l-2.3-1.9-3 .1-1-2.8-2.6-1.6.6-2.9L2.1 11l1.9-2.3-.1-3 2.8-1L8.4 2.1l2.9.6z"/><path d="M7.6 12.4l3 3 5.8-6.2" fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export function verified(u) {
  if (u?.is_official || u?.author_official) return `<span class="verified" title="Официальный аккаунт Abium" role="img" aria-label="Подтверждённый аккаунт">${VERIFIED_SVG}</span>`;
  if (Number(u?.dev_rank ?? u?.author_dev_rank) === 2) return `<span class="verified" title="Главный разработчик Abium" role="img" aria-label="Подтверждённый аккаунт: главный разработчик">${VERIFIED_SVG}</span>`;
  return '';
}
/** Совместимость: раньше была плашка «Официальный» — теперь галочка выводится рядом с именем. */
export function officialBadge() { return ''; }

// ---------- Страна по IP (DEV-42): офлайн-база GeoLite2 из пакета geoip-country, без запросов наружу ----------
const require_ = createRequire(import.meta.url);
let geoip = null;
try { geoip = require_('geoip-country'); } catch { geoip = null; }
const regionNames = { ru: new Intl.DisplayNames(['ru'], { type: 'region' }), en: new Intl.DisplayNames(['en'], { type: 'region' }) };
const PRIVATE_IP = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80)/i;
/** Код страны ('RU') для IP или null. */
export function ipCountry(ip) {
  const addr = String(ip || '').replace(/^::ffff:/, '');
  if (!addr || !geoip || PRIVATE_IP.test(addr)) return null;
  try { return geoip.lookup(addr)?.country || null; } catch { return null; }
}
/** IP с флагом и страной: «137.184.184.52 🇺🇸 США». Страна определяется примерно (по VPN — страна VPN). */
export function ipGeo(ip, lang = 'ru') {
  if (!ip) return '';
  const cc = ipCountry(ip);
  const addr = `<span class="mono">${esc(ip)}</span>`;
  if (!cc) return addr;
  const flag = String.fromCodePoint(...[...cc].map((c) => 0x1f1a5 + c.charCodeAt(0)));
  let name = cc;
  try { name = (regionNames[lang] || regionNames.ru).of(cc) || cc; } catch { /* оставляем код */ }
  return `${addr} <span class="ip-geo" title="${esc(name)} · ${cc}" data-noi18n><span aria-hidden="true">${flag}</span> ${esc(name)}</span>`;
}

/** Анимированные рамки вокруг аватара (выбираются в профиле). Ключ хранится в users.avatar_frame. */
export const AVATAR_FRAMES = [
  ['', 'Без рамки'],
  ['glow', 'Сияние'],
  ['spin', 'Вихрь'],
  ['rainbow', 'Радуга'],
  ['neon', 'Неон'],
  ['fire', 'Огонь'],
  ['gold', 'Золото'],
  ['orbit', 'Орбита'],
  ['sparkle', 'Звёзды'],
];
const FRAME_KEYS = new Set(AVATAR_FRAMES.map(([k]) => k).filter(Boolean));
// Рамки участников по логину: аватар рисуется из строк самых разных запросов (автор темы, отправитель,
// участник беседы…), и не во всех есть колонка avatar_frame. Поэтому выбранные рамки держим в памяти.
const frameByName = new Map();
export function setAvatarFrames(rows) {
  frameByName.clear();
  for (const r of rows) if (FRAME_KEYS.has(r.avatar_frame)) frameByName.set(String(r.username).toLowerCase(), r.avatar_frame);
}
export function setAvatarFrame(username, frame) {
  const key = String(username).toLowerCase();
  if (FRAME_KEYS.has(frame)) frameByName.set(key, frame); else frameByName.delete(key);
}
const frameOf = (user, name) => {
  const own = user?.avatar_frame;
  const f = typeof own === 'string' ? own : frameByName.get(String(name).toLowerCase());
  return FRAME_KEYS.has(f) ? f : '';
};

export function avatar(user, size = 40) {
  if (user?.is_official || user?.author_official || user?.actor_official) {
    const file = user?.avatar_file ?? user?.author_avatar ?? user?.actor_avatar;
    const inner = file && /^[\w.-]+\.webp$/.test(file) ? `<img src="/media/${file}" alt="" loading="lazy" decoding="async">` : officialLogo();
    return `<span class="avatar-official" style="--s:${size}px" aria-hidden="true"><span class="ao-ring"></span><span class="ao-in">${inner}</span></span>`;
  }
  const name = user?.username ?? user?.author ?? user?.actor ?? '?';
  const hue = Number(user?.avatar_hue ?? user?.author_hue ?? 220) % 360;
  const file = user?.avatar_file ?? user?.author_avatar ?? user?.actor_avatar;
  const inner = file && /^[\w.-]+\.webp$/.test(file)
    ? `<img class="avatar avatar-img" src="/media/${file}" alt="" width="${size}" height="${size}" style="--s:${size}px" loading="lazy" decoding="async">`
    : `<span class="avatar" style="--h:${hue};--s:${size}px" aria-hidden="true">${esc(String(name).slice(0, 2).toUpperCase())}</span>`;
  const frame = size >= 24 ? frameOf(user, name) : '';
  return frame ? `<span class="av-fx fx-${frame}" style="--s:${size}px">${inner}</span>` : inner;
}

/** Аватар с точкой присутствия: зелёная — в сети, серая — не в сети. p — результат presenceOf. */
export function presenceAvatar(user, size, p) {
  const av = avatar(user, size);
  if (!p) return av;
  const label = p.online ? 'В сети' : p.text[0].toUpperCase() + p.text.slice(1);
  const dot = p.hidden ? '' : `<span class="pres-dot ${p.online ? 'on' : 'off'}" title="${esc(label)}" aria-label="${esc(label)}" role="img"></span>`;
  return `<span class="pres-ava" style="--s:${size}px">${av}${dot}</span>`;
}

export const ROLE_LABELS = { admin: 'Администратор', moderator: 'Модератор', user: 'Участник', developer: 'Разработчик', lead_developer: 'Главный разработчик' };
/** Роль для отображения: разработчики — это модераторы с рангом разработчика. */
export const roleKey = (role, devRank) => (role === 'moderator' && Number(devRank) === 2 ? 'lead_developer' : role === 'moderator' && Number(devRank) === 1 ? 'developer' : role);
const CHROME = (text, lead) => `<span class="badge badge-chrome${lead ? ' lead' : ''}" title="${lead ? 'Главный разработчик Abium' : 'Разработчик Abium'} — права модератора"><svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><path d="m8 7-5 5 5 5M16 7l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>${text}</span>`;
export function roleBadge(role, isSystem = false, devRank = 0) {
  if (isSystem) return '<span class="badge badge-system" title="Служебный аккаунт платформы — не принадлежит человеку">Технический</span>';
  if (role === 'moderator' && Number(devRank) === 2) return CHROME('Главный разработчик', true);
  if (role === 'moderator' && Number(devRank) === 1) return CHROME('Разработчик', false);
  if (role === 'admin') return '<span class="badge badge-admin">Команда Abium</span>';
  if (role === 'moderator') return '<span class="badge badge-mod">Модератор</span>';
  return '';
}

export { esc };

// Наборы для выбора в редакторе (DEV-17)
export { EMOJI as emojiSet, STICKERS as stickerSet, emojiClientSet, emojiPlain } from './emoji.js';

/**
 * Куда ведёт уведомление (DEV-26). У новых уведомлений ссылка хранится в базе,
 * для старых — выводится из вида и текста (номер заказа, тикета, обращения).
 */
export function notifLink(n) {
  if (n.link) return n.link;
  if (n.post_id) return `/forum/p/${n.post_id}`;
  if (n.thread_id) return `/forum/t/${n.thread_id}`;
  const t = String(n.text ?? '');
  const num = (re) => (t.match(re) || [])[1];
  switch (n.kind) {
    case 'ticket': { const id = num(/DEV-(\d+)/); return id ? `/admin/tickets/${id}` : '/admin/tickets'; }
    case 'support': { const id = num(/#(\d+)/); return id ? `/me/support/${id}` : '/me/support'; }
    case 'support_staff': { const id = num(/#(\d+)/); return id ? `/admin/support/${id}` : '/admin/support'; }
    case 'withdrawal': return '/me/wallet#withdraw';
    case 'tip': return '/me/wallet';
    case 'report': return '/me/reports';
    case 'level': return '/levels';
    case 'friend': return /принял/.test(t) && n.actor ? `/messenger/@${n.actor}` : '/me/friends';
    case 'abm': case 'system': {
      const order = num(/заказ[уа]? №(\d+)/i);
      if (/новый заказ|на проверк/i.test(t) && /Покупка ABM/.test(t) && n.kind === 'system' && !/ваш/i.test(t)) return '/admin/exchange';
      if (order) return `/buy/order/${order}`;
      if (/роль/i.test(t)) return '/me';
      if (/аватар|шапк/i.test(t)) return '/me/profile';
      if (/2FA|парол|вход|аккаунт/i.test(t)) return '/me/security';
      return n.kind === 'abm' ? '/me/wallet' : null;
    }
    default: return null;
  }
}
