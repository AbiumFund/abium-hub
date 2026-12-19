// Рисует набор эмодзи и стикеров форума в public/emoji/*.svg (DEV-17). Запуск: node scripts/build-emoji.mjs
// Файлы статичные и маленькие; анимация делается CSS-классами на сайте (public/css/app.css, .emo-*, .st-*).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/emoji');
fs.mkdirSync(OUT, { recursive: true });
const svg = (vb, body, defs = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${defs ? `<defs>${defs}</defs>` : ''}${body}</svg>`;
const E = (body, defs) => svg('0 0 64 64', body, defs);

// --- общие детали ---
const faceDefs = '<radialGradient id="f" cx=".38" cy=".32" r=".8"><stop offset="0" stop-color="#FFE27A"/><stop offset=".7" stop-color="#FFC83D"/><stop offset="1" stop-color="#F2A21C"/></radialGradient>';
const face = '<circle cx="32" cy="32" r="28" fill="url(#f)"/>';
const skin = '#FFC83D', skinD = '#E9A21F';
const hand = (t) => `<g transform="${t}"><rect x="18" y="26" width="26" height="26" rx="11" fill="${skin}"/><rect x="18" y="10" width="7" height="24" rx="3.5" fill="${skin}"/><rect x="25" y="6" width="7" height="26" rx="3.5" fill="${skin}"/><rect x="32" y="8" width="7" height="24" rx="3.5" fill="${skin}"/><rect x="38.5" y="13" width="6.5" height="20" rx="3.2" fill="${skin}"/><rect x="9" y="30" width="16" height="7" rx="3.5" transform="rotate(-35 17 33)" fill="${skin}"/><path d="M22 44q9 5 18 0" stroke="${skinD}" stroke-width="1.6" fill="none" stroke-linecap="round"/></g>`;

const emoji = {
  wave: E(`${hand('rotate(-12 32 40)')}<path d="M50 12q5 4 5 10M54 8q7 6 7 15" stroke="#8FB0FF" stroke-width="2.4" fill="none" stroke-linecap="round"/>`),
  point_down: E(`<rect x="15" y="8" width="30" height="28" rx="12" fill="${skin}"/><rect x="27" y="26" width="9" height="32" rx="4.5" fill="${skin}"/><path d="M19 16h22M19 23h22" stroke="${skinD}" stroke-width="1.6" stroke-linecap="round"/><rect x="11" y="18" width="9" height="16" rx="4.5" fill="${skin}"/>`),
  thumbsup: E(`<rect x="10" y="28" width="11" height="26" rx="3" fill="#5B8CFF"/><path d="M21 30l9-16c2-4 8-3 8 2l-2 10h14c4 0 6 4 5 7l-5 18c-1 3-3 4-6 4H21z" fill="${skin}"/><path d="M36 38h15M35 45h13" stroke="${skinD}" stroke-width="1.6" stroke-linecap="round"/>`),
  clap: E(`${hand('rotate(-25 32 40) translate(-6 2) scale(.9)')}${hand('rotate(20 32 40) translate(10 4) scale(.85)')}<path d="M10 10l4 5M30 4v6M50 10l-4 5" stroke="#FFD54A" stroke-width="2.6" stroke-linecap="round"/>`),
  fire: E('<path d="M32 4c4 10 18 16 18 32a18 18 0 0 1-36 0c0-9 5-14 9-18 0 6 3 9 5 10C27 20 26 12 32 4z" fill="url(#fi)"/><path d="M32 30c3 5 9 8 9 15a9 9 0 0 1-18 0c0-5 4-8 5-11 1 3 2 4 3 4 0-3 0-6 1-8z" fill="#FFE27A"/>', '<linearGradient id="fi" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#F0441F"/><stop offset="1" stop-color="#FF9A1F"/></linearGradient>'),
  heart: E('<path d="M32 56S6 40 6 22A13 13 0 0 1 32 15a13 13 0 0 1 26 7c0 18-26 34-26 34z" fill="url(#h)"/><ellipse cx="20" cy="21" rx="5" ry="3" fill="#fff" opacity=".45" transform="rotate(-30 20 21)"/>', '<linearGradient id="h" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF5C7A"/><stop offset="1" stop-color="#D81E4A"/></linearGradient>'),
  joy: E(`${face}<path d="M17 26q5-6 10 0M37 26q5-6 10 0" stroke="#5a3a12" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M16 36h32q-2 16-16 16T16 36z" fill="#5a3a12"/><path d="M22 37h20v4H22z" fill="#fff"/><path d="M10 28q-6 8-2 14 6-2 5-10zM54 28q6 8 2 14-6-2-5-10z" fill="#5BC0FF"/>`, faceDefs),
  cool: E(`${face}<path d="M10 22h44v4l-4 10H38l-4-8h-4l-4 8H14l-4-10z" fill="#111827"/><path d="M15 24l6 0-3 5zM40 24l6 0-3 5z" fill="#4b5f8a"/><path d="M22 44q10 7 20 0" stroke="#5a3a12" stroke-width="3" fill="none" stroke-linecap="round"/>`, faceDefs),
  think: E(`${face}<circle cx="23" cy="27" r="3.5" fill="#5a3a12"/><circle cx="42" cy="27" r="3.5" fill="#5a3a12"/><path d="M17 19q6-4 11-1M37 16q6-2 10 3" stroke="#5a3a12" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M26 42h14" stroke="#5a3a12" stroke-width="3" stroke-linecap="round"/><path d="M14 50c2-6 10-8 14-4l-3 3c4 2 4 6 0 8H16c-3 0-4-4-2-7z" fill="${skinD}"/>`, faceDefs),
  eyes: E('<ellipse cx="20" cy="32" rx="13" ry="18" fill="#fff" stroke="#c9d3e6" stroke-width="2"/><ellipse cx="44" cy="32" rx="13" ry="18" fill="#fff" stroke="#c9d3e6" stroke-width="2"/><circle cx="25" cy="33" r="6" fill="#111827"/><circle cx="49" cy="33" r="6" fill="#111827"/><circle cx="27" cy="31" r="2" fill="#fff"/><circle cx="51" cy="31" r="2" fill="#fff"/>'),
  party: E('<path d="M8 58l14-38 22 22z" fill="#FFB020"/><path d="M12 47l6-16 8 8M15 55l3-8" stroke="#E0442B" stroke-width="3" fill="none"/><circle cx="44" cy="12" r="3" fill="#5B8CFF"/><circle cx="54" cy="26" r="3" fill="#F25C8B"/><rect x="34" y="20" width="5" height="5" rx="1" fill="#3ED598" transform="rotate(25 36 22)"/><path d="M40 6q4 6 0 10M50 36q6-2 10 2M28 12q-2-6 2-9" stroke="#B18CFF" stroke-width="2.6" fill="none" stroke-linecap="round"/>'),
  rocket: E('<path d="M44 8c6-2 12-2 12-2s0 6-2 12L36 40l-12-12z" fill="#E8ECF4"/><circle cx="42" cy="22" r="5" fill="#5B8CFF" stroke="#2a3b60" stroke-width="2"/><path d="M24 28l-10 2-6 8 12-2zM36 40l-2 10-8 6 2-12z" fill="#F25C5C"/><path d="M22 42c-6 2-10 8-12 14 6-2 12-6 14-12z" fill="#FFB020"/><path d="M20 44c-3 1-5 4-6 8 4-1 7-3 8-6z" fill="#FFE27A"/>'),
  hundred: E('<text x="32" y="40" font-family="Arial,Helvetica,sans-serif" font-size="27" font-weight="900" fill="#E5233F" text-anchor="middle" font-style="italic" letter-spacing="-1">100</text><path d="M8 47h46M12 53h38" stroke="#E5233F" stroke-width="3.5" stroke-linecap="round"/>'),
  check: E('<rect x="6" y="6" width="52" height="52" rx="14" fill="#2BB673"/><path d="M18 33l9 9 19-20" stroke="#fff" stroke-width="7" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'),
  star: E('<path d="M32 4l8 18 19 2-14 13 4 19-17-10-17 10 4-19L5 24l19-2z" fill="url(#s)" stroke="#E59A00" stroke-width="2" stroke-linejoin="round"/>', '<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE27A"/><stop offset="1" stop-color="#FFB020"/></linearGradient>'),
  gem: E('<path d="M6 24l12-14h28l12 14-26 32z" fill="#7FD4FF"/><path d="M6 24h52M18 10l6 14 8-14 8 14 6-14M24 24l8 32 8-32" stroke="#fff" stroke-opacity=".7" stroke-width="1.6" fill="none"/><path d="M18 10l6 14H6z" fill="#B9E9FF"/><path d="M40 24l-8 32 26-32z" fill="#4AB3EE"/>'),
  abm: E('<circle cx="32" cy="32" r="28" fill="url(#c)" stroke="#8FB0FF" stroke-width="3"/><path d="M32 16 21 46M32 16l11 30M25 36h14" stroke="#E8ECF4" stroke-width="5" stroke-linecap="round" fill="none"/><circle cx="32" cy="16" r="3.5" fill="#E8ECF4"/>', '<linearGradient id="c" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5B8CFF"/><stop offset="1" stop-color="#2a3b9a"/></linearGradient>'),
};

// --- бегемотик для стикеров (как на главной) ---
const H = '#a3b4e6', HL = '#c9d5f6';
const hippo = ({ eyes = 'open', mouth = 'smile', extra = '', front = '', arm = '' } = {}) => {
  const eyesSvg = {
    open: '<circle cx="96" cy="86" r="10" fill="#0B1220"/><circle cx="144" cy="86" r="10" fill="#0B1220"/><circle cx="99" cy="83" r="3.6" fill="#fff"/><circle cx="147" cy="83" r="3.6" fill="#fff"/>',
    happy: '<path d="M86 90q10-12 20 0M134 90q10-12 20 0" stroke="#0B1220" stroke-width="5" fill="none" stroke-linecap="round"/>',
    heart: '<path d="M96 98s-14-8-14-17a7 7 0 0 1 14-4 7 7 0 0 1 14 4c0 9-14 17-14 17zM144 98s-14-8-14-17a7 7 0 0 1 14-4 7 7 0 0 1 14 4c0 9-14 17-14 17z" fill="#F25C7A"/>',
    sad: '<path d="M86 84l18-7M154 84l-18-7" stroke="#0B1220" stroke-width="4" stroke-linecap="round"/><circle cx="96" cy="92" r="8" fill="#0B1220"/><circle cx="144" cy="92" r="8" fill="#0B1220"/><path d="M150 100q-6 12 0 18 6-6 0-18z" fill="#5BC0FF"/>',
    sleepy: '<path d="M86 88q10 6 20 0M134 88q10 6 20 0" stroke="#0B1220" stroke-width="5" fill="none" stroke-linecap="round"/>',
  }[eyes];
  const mouthSvg = {
    smile: '<path d="M100 146 Q120 160 140 146" stroke="#2a3b60" stroke-width="3" fill="none" stroke-linecap="round"/><rect x="111" y="151" width="7" height="7" rx="1.5" fill="#fff"/><rect x="122" y="151" width="7" height="7" rx="1.5" fill="#fff"/>',
    open: '<path d="M98 142h44q-4 26-22 26t-22-26z" fill="#2a3b60"/><path d="M108 162q12 8 24 0" fill="#F25C7A"/><rect x="111" y="143" width="7" height="7" rx="1.5" fill="#fff"/><rect x="122" y="143" width="7" height="7" rx="1.5" fill="#fff"/>',
    sad: '<path d="M104 156 Q120 144 136 156" stroke="#2a3b60" stroke-width="3" fill="none" stroke-linecap="round"/>',
    o: '<ellipse cx="120" cy="152" rx="8" ry="9" fill="#2a3b60"/>',
  }[mouth];
  return `<g>${extra}<ellipse cx="120" cy="182" rx="74" ry="48" fill="${H}"/><ellipse cx="120" cy="192" rx="44" ry="30" fill="${HL}" opacity=".55"/><ellipse cx="84" cy="226" rx="18" ry="9" fill="#7489bd"/><ellipse cx="156" cy="226" rx="18" ry="9" fill="#7489bd"/><circle cx="120" cy="170" r="7" fill="#5B8CFF"/>${arm}<ellipse cx="78" cy="52" rx="13" ry="15" fill="${H}"/><ellipse cx="78" cy="54" rx="6" ry="8" fill="#e9a6bd" opacity=".8"/><ellipse cx="162" cy="52" rx="13" ry="15" fill="${H}"/><ellipse cx="162" cy="54" rx="6" ry="8" fill="#e9a6bd" opacity=".8"/><ellipse cx="120" cy="96" rx="60" ry="50" fill="${H}"/><ellipse cx="120" cy="132" rx="72" ry="40" fill="${HL}"/><ellipse cx="66" cy="122" rx="11" ry="7" fill="#f2a5b8" opacity=".55"/><ellipse cx="174" cy="122" rx="11" ry="7" fill="#f2a5b8" opacity=".55"/>${eyesSvg}<ellipse cx="102" cy="122" rx="5" ry="7" fill="#6a7fb4"/><ellipse cx="138" cy="122" rx="5" ry="7" fill="#6a7fb4"/>${mouthSvg}${front}</g>`;
};
const S = (body) => svg('0 0 240 250', body);
const label = (text, y = 30, x = 190) => `<g transform="rotate(8 ${x} ${y})"><rect x="${x - 56}" y="${y - 22}" width="112" height="36" rx="18" fill="#5B8CFF"/><text x="${x}" y="${y + 3}" font-family="Arial,Helvetica,sans-serif" font-size="19" font-weight="800" fill="#fff" text-anchor="middle">${text}</text></g>`;
const heartP = (x, y, s, c = '#F25C7A') => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 10S-10 4-10-2a5 5 0 0 1 10-3 5 5 0 0 1 10 3c0 6-10 12-10 12z" fill="${c}"/>`;
const armUp = '<ellipse cx="190" cy="120" rx="16" ry="34" fill="#a3b4e6" transform="rotate(30 190 140)"/><ellipse cx="204" cy="94" rx="14" ry="13" fill="#c9d5f6"/>';

const stickers = {
  emoji_hippo: null,
  sticker_hi: S(hippo({ arm: armUp }) + label('Привет!', 28, 70)),
  sticker_love: S(hippo({ eyes: 'heart' }) + heartP(36, 50, 1.8) + heartP(206, 40, 1.4) + heartP(200, 120, 1.1, '#FF8FA8')),
  sticker_lol: S(hippo({ eyes: 'happy', mouth: 'open', front: '<path d="M70 96q-12 14-6 24 10-4 8-18zM170 96q12 14 6 24-10-4-8-18z" fill="#5BC0FF"/>' }) + label('ХА-ХА', 26, 186)),
  sticker_cool: S(hippo({ front: '<path d="M72 74h96v8l-8 18h-26l-8-14h-12l-8 14H80l-8-18z" fill="#0B1220"/><path d="M84 80h18l-8 12zM138 80h18l-8 12z" fill="#4b5f8a"/>' })),
  sticker_gm: S(hippo({ eyes: 'sleepy' }) + '<g><path d="M170 176h34v34a12 12 0 0 1-12 12h-10a12 12 0 0 1-12-12z" fill="#E8ECF4"/><path d="M204 184q12 0 12 10t-12 10" stroke="#E8ECF4" stroke-width="5" fill="none"/><path d="M180 168q-6-10 0-18M192 166q-6-10 0-18" stroke="#c9d3e6" stroke-width="3" fill="none" stroke-linecap="round"/></g>' + label('GM ☀', 28, 64)),
  sticker_moon: S('<circle cx="40" cy="40" r="24" fill="#FFE27A"/><circle cx="32" cy="34" r="5" fill="#F2C94C"/><circle cx="48" cy="50" r="4" fill="#F2C94C"/><path d="M14 92l3 6 6 1-5 4 1 6-5-3-5 3 1-6-5-4 6-1zM70 14l2 4 4 1-3 3 1 4-4-2-4 2 1-4-3-3 4-1z" fill="#FFE27A"/>' + hippo({ eyes: 'happy', mouth: 'open' }) + '<g transform="translate(206 120) rotate(20)"><path d="M0-62c14 14 18 36 14 62h-28c-4-26 0-48 14-62z" fill="#E8ECF4"/><circle cy="-26" r="8" fill="#5B8CFF" stroke="#2a3b60" stroke-width="3"/><path d="M-14-10l-14 22 14-4zM14-10l14 22-14-4z" fill="#F25C5C"/><path d="M-10 0q10 34 20 0z" fill="#FFB020"/><path d="M-5 0q5 18 10 0z" fill="#FFE27A"/></g>'),
  sticker_sad: S(hippo({ eyes: 'sad', mouth: 'sad' })),
  sticker_thanks: S(hippo({ eyes: 'happy' }) + heartP(120, 200, 1.6) + label('Спасибо!', 28, 120)),
  sticker_abm: S(hippo({ eyes: 'heart', mouth: 'open' }) + '<g transform="translate(176 150)"><circle r="34" fill="#3d5fd0" stroke="#8FB0FF" stroke-width="4"/><path d="M0-18-11 14M0-18l11 32M-7 4h14" stroke="#E8ECF4" stroke-width="5" stroke-linecap="round" fill="none"/></g>'),
};
emoji.hippo = svg('40 20 160 160', hippo({ eyes: 'open' }).replace(/<ellipse cx="120" cy="182"[\s\S]*?<circle cx="120" cy="170" r="7" fill="#5B8CFF"\/>/, ''));
delete stickers.emoji_hippo;

let n = 0;
for (const [k, v] of Object.entries({ ...emoji, ...stickers })) { fs.writeFileSync(path.join(OUT, `${k}.svg`), `${v}\n`); n++; }
console.log(`${n} файлов в public/emoji`);
