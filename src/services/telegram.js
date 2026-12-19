// Telegram-бот Abium Hub (DEV-31).
// Обозреватель сети Abium (блоки, транзакции, адреса, газ, эмиссия, слежение за адресами),
// сайт (новости с рассылкой, обсуждаемое, профиль, баланс, кошелёк, уведомления, ABM Reward),
// вход на сайт через Telegram, уведомления о входах, а команде — новые тикеты, заявки на вывод и сбои сети.
// Русский и английский; каждое сообщение — картинка с подписью, без эмодзи.
//
// Работает через long polling (getUpdates): серверу не нужен входящий вебхук.
// Токен берётся из TELEGRAM_BOT_TOKEN; без токена бот выключен, сайт работает как раньше.
// Одноразовые ссылки привязки и входа хранятся только в виде SHA-256 и живут 10 и 5 минут.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { now } from '../db/index.js';
import { levelOf } from '../lib/util.js';
import { translate } from '../lib/i18n.js';
import { ipGeo } from '../lib/view.js';
import { canTickets, ticketCode, TYPE, PRIORITY, STATUS, AREA } from './tickets.js';
import { nextDrawMoment } from './weeklyReward.js';
import { T, imgFor, ACTIONS, escHtml } from './telegramTexts.js';

const LINK_TTL = 10 * 60_000;
const LOGIN_TTL = 5 * 60_000;
const WATCH_LIMIT = 5;
const CAPTION_MAX = 1024;
const IMG_DIR = new URL('../../assets/telegram/', import.meta.url);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const newToken = () => crypto.randomBytes(24).toString('base64url'); // 32 символа: влезает в /start (до 64)
const stripTags = (s) => String(s).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const noEmoji = (s) => String(s).replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/^\s+/, '');
const plain = (md, max) => { const s = String(md ?? '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#*_`>~|]/g, '').replace(/\s+/g, ' ').trim(); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isAddr = (s) => /^0x[0-9a-fA-F]{40}$/.test(s);
const isHash = (s) => /^0x[0-9a-fA-F]{64}$/.test(s);

/** Короткое описание браузера из User-Agent: «Chrome, Windows». */
export function shortUa(ua = '', lang = 'ru') {
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /YaBrowser/.test(ua) ? (lang === 'en' ? 'Yandex Browser' : 'Яндекс Браузер') : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : (lang === 'en' ? 'browser' : 'браузер');
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${b}, ${os}` : b;
}

/** Форматирование чисел и величин сети для языка l. */
export function fmt(l) {
  const loc = l === 'en' ? 'en-US' : 'ru-RU';
  const u = T[l].unit;
  const big = (v) => { try { return BigInt(v ?? 0); } catch { return 0n; } };
  const dec = (v, scale, digits) => {
    const n = big(v); const neg = n < 0n; const a = neg ? -n : n;
    const base = 10n ** BigInt(scale);
    const whole = (a / base).toLocaleString(loc);
    const fracAll = (a % base).toString().padStart(scale, '0').replace(/0+$/, '');
    // очень маленькие суммы (комиссии) не округляем до нуля
    const frac = a > 0n && a < base && !fracAll.slice(0, digits).replace(/0/g, '') ? fracAll : fracAll.slice(0, digits).replace(/0+$/, '');
    return `${neg ? '−' : ''}${whole}${frac ? (l === 'en' ? '.' : ',') + frac : ''}`;
  };
  const x = {
    n: (v) => Number(v ?? 0).toLocaleString(loc),
    abm: (wei) => dec(wei, 18, 4),
    units: (units) => dec(units, 8, 4), // внутренний баланс сайта (8 знаков)
    gwei: (wei) => dec(wei, 9, 3),
    short: (h) => (String(h).length > 18 ? `${String(h).slice(0, 10)}…${String(h).slice(-6)}` : String(h)),
    dur: (sec) => { sec = Math.max(0, Math.round(sec)); const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60); return d ? `${d} ${u.d} ${h} ${u.h}` : h ? `${h} ${u.h} ${m} ${u.m}` : m ? `${m} ${u.m}` : `${sec} ${u.s}`; },
    ago: (ts) => { const s = Math.round(Date.now() / 1000 - Number(ts)); return s < 3 ? u.now : `${x.dur(s)} ${u.ago}`; },
    agoMs: (ms) => x.ago(ms / 1000),
    date: (ms) => new Date(ms).toLocaleDateString(loc, { day: 'numeric', month: 'long', timeZone: 'Europe/Moscow' }),
    dateTime: (ms) => new Date(ms).toLocaleString(loc, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' }),
  };
  return x;
}

export function createTelegram({ db, config, chain, audit, tickets = null, logger = console, api: injectedApi = null }) {
  const token = config.telegram?.token || '';
  const enabled = Boolean(token || injectedApi);
  const site = String(config.siteUrl || '').replace(/\/$/, '');
  const link = (path) => `${site}${path}`;
  const urlBtn = (text, path) => ({ text, url: link(path) });
  const native = () => Boolean(chain?.native);
  let botName = '';
  let running = false;
  let offset = 0;
  const timers = [];

  async function api(method, params = {}) {
    if (injectedApi) return injectedApi(method, params);
    // Картинка, которой ещё нет на серверах Telegram, отправляется файлом (multipart), дальше — по file_id.
    let body; let headers = { 'Content-Type': 'application/json' };
    if (params.photo instanceof URL) {
      body = new FormData();
      for (const [k, v] of Object.entries(params)) {
        if (k === 'photo') body.append('photo', new Blob([fs.readFileSync(v)], { type: 'image/jpeg' }), 'image.jpg');
        else body.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
      }
      headers = {};
    } else body = JSON.stringify(params);
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers, body, signal: AbortSignal.timeout(method === 'getUpdates' ? 40_000 : 30_000),
    });
    const data = await r.json().catch(() => ({}));
    if (!data.ok) { const err = new Error(`Telegram ${method}: ${data.description || r.status}`); err.code = data.error_code; throw err; }
    return data.result;
  }

  // ---------- Пользователи, чаты, язык ----------
  const userByChat = (chatId) => db.get('SELECT * FROM users WHERE telegram_id = ?', String(chatId));
  const chatRow = (chatId) => db.get('SELECT * FROM tg_chats WHERE chat_id = ?', String(chatId));
  const touchChat = (chatId, l) => db.run('INSERT INTO tg_chats(chat_id, lang) VALUES (?, ?) ON CONFLICT(chat_id) DO NOTHING', String(chatId), l);
  // Язык: у привязанного аккаунта — users.telegram_lang, иначе выбранный в этом чате, иначе язык Telegram.
  const langOf = (u, from, chatId) => {
    if (u?.telegram_lang === 'en' || u?.telegram_lang === 'ru') return u.telegram_lang;
    const c = chatId != null ? chatRow(chatId)?.lang : null;
    if (c === 'en' || c === 'ru') return c;
    return from?.language_code && !/^(ru|uk|be|kk)/.test(from.language_code) ? 'en' : 'ru';
  };
  const setLang = (chatId, u, l) => {
    db.run('INSERT INTO tg_chats(chat_id, lang) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET lang = excluded.lang', String(chatId), l);
    if (u) db.run('UPDATE users SET telegram_lang = ? WHERE id = ?', l, u.id);
  };
  const isTeam = (u) => canTickets(u);
  const isStaff = (u) => Boolean(u && (u.role === 'admin' || u.role === 'moderator'));
  const isAdmin = (u) => u?.role === 'admin';
  const userLang = (u) => (u?.telegram_lang === 'en' ? 'en' : 'ru');

  // Клавиатура — одна строка: самое нужное и «Меню», остальные разделы — кнопками под сообщением меню.
  const kbRows = (l, u) => { const k = T[l].kb; return [[u ? k.balance : k.news, k.net, k.top, k.menu]]; };
  // «Тикеты» — разработчикам и администраторам, «Админка» — только администраторам.
  function menuView(l, u) {
    const k = T[l].kb; const b = (key) => ({ text: k[key], callback_data: `m:${key}` });
    const rows = u ? [[b('balance'), b('wallet'), b('me')], [b('net'), b('chain'), b('news')], [b('top'), b('reward'), b('settings')]]
      : [[b('net'), b('chain'), b('news')], [b('top'), b('reward'), b('settings')]];
    const team = [...(isTeam(u) ? [b('tickets')] : []), ...(isAdmin(u) ? [b('admin')] : [])];
    if (team.length) rows.push(team);
    rows.push([b('help')]);
    return { text: T[l].menu, img: 'help', rows };
  }
  const keyboard = (l, u = null) => ({ keyboard: kbRows(l, u).map((r) => r.map((text) => ({ text }))), resize_keyboard: true, is_persistent: true });
  const kbSig = (l, u) => kbRows(l, u).map((r) => r.join('|')).join('/');

  // Каждое сообщение — картинка с подписью. file_id запоминаем, чтобы не загружать файл повторно.
  const fileIds = new Map();
  async function send(chatId, text, extra = {}, img = 'chat') {
    // Подпись к картинке — до 1024 символов; длинное сообщение уходит текстом.
    if (stripTags(text).length > CAPTION_MAX) return api('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
    const cached = fileIds.get(img);
    try {
      const res = await api('sendPhoto', { chat_id: chatId, photo: cached || new URL(`${img}.jpg`, IMG_DIR), caption: text, parse_mode: 'HTML', ...extra });
      const id = res?.photo?.at?.(-1)?.file_id;
      if (id && !cached) fileIds.set(img, id);
      return res;
    } catch (e) {
      if (e.code === 403) throw e; // бот заблокирован — пусть разбирается вызывающий
      if (cached) fileIds.delete(img);
      logger.warn?.(`[telegram] фото ${img}: ${e.message}`);
      return api('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
    }
  }
  // Ответ с главной клавиатурой; запоминаем, какая клавиатура у чата сейчас
  const reply = async (chatId, l, u, key, text, extra = {}) => {
    const res = await send(chatId, text, { reply_markup: keyboard(l, u), ...extra }, imgFor(key, l));
    db.run('UPDATE tg_chats SET kb = ? WHERE chat_id = ?', kbSig(l, u), String(chatId));
    return res;
  };
  /** У чата старая клавиатура (бот обновился, сменилась роль или язык) — присылаем новую. */
  async function refreshKeyboard(chatId, l, u) {
    const c = chatRow(chatId);
    if (!c || c.kb === kbSig(l, u)) return false;
    await reply(chatId, l, u, 'help', T[l].kbUpdated);
    return true;
  }
  // Ответ с кнопками под сообщением
  const show = (chatId, l, v) => send(chatId, v.text, v.rows?.length ? { reply_markup: { inline_keyboard: v.rows } } : {}, imgFor(v.img, l));
  const ipLine = (ip, l) => (ip ? stripTags(ipGeo(ip, l)).replace(/\s+/g, ' ').trim() : '—');

  // ---------- Привязка и вход: со стороны сайта ----------
  function createLinkToken(userId) {
    db.run('DELETE FROM tg_link_tokens WHERE expires_at < ? OR user_id = ?', now(), userId);
    const t = newToken();
    db.run('INSERT INTO tg_link_tokens(token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha(t), userId, now() + LINK_TTL);
    return { url: `https://t.me/${botName}?start=link_${t}`, bot: botName };
  }
  function unlink(userId, { ip, actorId = userId } = {}) {
    const u = db.get('SELECT telegram_id FROM users WHERE id = ?', userId);
    if (!u?.telegram_id) return false;
    db.run('UPDATE users SET telegram_id = NULL, telegram_username = NULL WHERE id = ?', userId);
    audit.log('telegram.unlinked', { actorId, targetType: 'user', targetId: userId, ip });
    return true;
  }
  function setNotify(userId, on) { db.run('UPDATE users SET telegram_notify = ? WHERE id = ?', on ? 1 : 0, userId); }

  /** Начать вход через Telegram: ссылка для бота + ключ браузера (кладётся в httpOnly-cookie). */
  function startLogin({ ip, ua }) {
    db.run('DELETE FROM tg_logins WHERE expires_at < ?', now() - 60 * 60_000);
    const t = newToken(); const browser = newToken();
    const id = Number(db.run('INSERT INTO tg_logins(token_hash, browser_hash, ip, ua, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      sha(t), sha(browser), ip ?? null, String(ua ?? '').slice(0, 300), now(), now() + LOGIN_TTL).lastInsertRowid);
    return { id, browser, url: `https://t.me/${botName}?start=login_${t}` };
  }
  /** Проверка из браузера: { status, user? }. Одобренный запрос отдаётся один раз и только своему браузеру. */
  function checkLogin(id, browser) {
    const r = db.get('SELECT * FROM tg_logins WHERE id = ?', Number(id));
    if (!r || !browser || r.browser_hash !== sha(browser)) return { status: 'missing' };
    if (r.status === 'pending' && r.expires_at < now()) return { status: 'expired' };
    if (r.status !== 'approved') return { status: r.status };
    const changed = db.run("UPDATE tg_logins SET status = 'used' WHERE id = ? AND status = 'approved'", r.id).changes;
    if (!changed) return { status: 'used' };
    return { status: 'approved', user: db.get('SELECT * FROM users WHERE id = ?', r.user_id) };
  }

  // ---------- Уведомления пользователю ----------
  function deliver(chatId, text, extra, img) {
    return send(chatId, text, extra, img).catch((e) => {
      if (e.code === 403) db.run('UPDATE tg_chats SET news = 0 WHERE chat_id = ?', String(chatId)); // бот заблокирован
      logger.warn?.(`[telegram] доставка: ${e.message}`);
    });
  }
  function notify(userId, text, img = 'chat', extra = {}) {
    if (!enabled) return;
    const u = db.get('SELECT telegram_id, telegram_notify FROM users WHERE id = ?', userId);
    if (!u?.telegram_id || !u.telegram_notify) return;
    deliver(u.telegram_id, text, extra, img);
  }
  function notifyLogin(user, { ip, ua }) {
    const u = db.get('SELECT username, telegram_lang FROM users WHERE id = ?', user.id);
    if (!u) return;
    const l = userLang(u);
    notify(user.id, T[l].loginNotice(u.username, ipLine(ip, l), shortUa(ua, l)), imgFor('loginNotice', l));
  }
  function notifySecurity(user, text) {
    const u = db.get('SELECT telegram_lang FROM users WHERE id = ?', user.id);
    const l = userLang(u);
    notify(user.id, T[l].security(l === 'en' ? translate(text) : text), imgFor('security', l));
  }

  const NOTIF_IMG = { abm: 'coin', tip: 'coin', withdrawal: 'coin', ticket: 'ticket', report: 'alarm', level: 'linked', support_staff: 'ticket', system: 'notify' };
  /** Каждое новое уведомление сайта — в Telegram (если включено в настройках). */
  function forwardNotification(userId, n) {
    if (!enabled) return;
    // по тикетам команда получает отдельные карточки с кнопками (см. onAudit) — дублировать не нужно
    if (n.kind === 'ticket') return;
    const u = db.get('SELECT telegram_id, telegram_site, telegram_tickets, telegram_lang FROM users WHERE id = ?', userId);
    if (!u?.telegram_id) return;
    // жалобы и обращения в поддержку — сигналы команды, у них своя настройка
    const teamAlert = n.kind === 'report' || n.kind === 'support_staff';
    if (teamAlert ? !u.telegram_tickets : !u.telegram_site) return;
    const l = userLang(u);
    const text = noEmoji(l === 'en' ? translate(n.text) : n.text);
    const body = n.kind === 'report' ? T[l].reportAlert(text) : n.kind === 'support_staff' ? T[l].supportAlert(text) : T[l].siteNotif(text);
    deliver(u.telegram_id, body, { reply_markup: { inline_keyboard: [[urlBtn(T[l].open, n.link || '/me/notifications')]] } }, imgFor(NOTIF_IMG[n.kind] ?? 'notify', l));
  }

  // ---------- Команде: тикеты, выводы, итоги раздачи ----------
  const teamChats = (pred) => db.all("SELECT * FROM users WHERE telegram_id IS NOT NULL AND telegram_tickets = 1 AND status = 'active'").filter(pred);
  function ticketView(t, l) {
    const tr = (s) => (l === 'en' ? translate(s) : s);
    return {
      code: ticketCode(t.id), title: t.title, author: t.author ?? '—', excerpt: plain(t.body_md, 350),
      type: tr(TYPE[t.type]?.label ?? t.type), priority: tr(PRIORITY[t.priority]?.label ?? t.priority).toLowerCase(), area: AREA[t.area]?.label ? tr(AREA[t.area].label) : '',
      status: tr(STATUS[t.status]?.label ?? t.status).toLowerCase(),
    };
  }
  /** Комментарий, взятие в работу, назначение, смена статуса (в т.ч. закрытие) — автору, исполнителю и главным в команде. */
  function ticketEvent(action, { actorId, targetId, meta = {} }) {
    const t = db.get('SELECT t.*, a.username author FROM tickets t JOIN users a ON a.id = t.author_id WHERE t.id = ?', Number(targetId));
    const actor = db.get('SELECT username FROM users WHERE id = ?', actorId);
    if (!t || !actor) return;
    const managers = (m) => m.role === 'admin' || (m.role === 'moderator' && Number(m.dev_rank) === 2);
    const to = teamChats((m) => m.id !== actorId && (m.id === t.author_id || m.id === t.assignee_id || managers(m)));
    let comment = null;
    if (action === 'ticket.commented') comment = db.get('SELECT body FROM ticket_comments WHERE id = ?', meta.comment)?.body ?? '';
    for (const m of to) {
      const l = userLang(m);
      const tr = (s) => (l === 'en' ? translate(s) : s);
      const st = (k) => tr(STATUS[k]?.label ?? k);
      let line;
      if (action === 'ticket.commented') line = T[l].tkComment(actor.username, plain(comment, 500));
      else if (action === 'ticket.assigned') {
        const target = meta.to ? db.get('SELECT username FROM users WHERE id = ?', meta.to)?.username : null;
        line = !target ? T[l].tkUnassigned(actor.username) : Number(meta.to) === actorId ? T[l].tkTaken(actor.username) : T[l].tkAssigned(actor.username, target);
      } else line = T[l].tkStatus(actor.username, st(meta.from), st(meta.to), STATUS[meta.to]?.open ? '' : plain(t.resolution, 300));
      deliver(m.telegram_id, T[l].tkEvent({ code: ticketCode(t.id), title: t.title }, line), { reply_markup: { inline_keyboard: [[urlBtn(T[l].ticketOpen, `/admin/tickets/${t.id}`)]] } }, imgFor('ticket', l));
    }
  }

  function onAudit(action, { actorId, targetId, meta }) {
    if (!enabled) return;
    if (action === 'ticket.created') {
      const t = db.get('SELECT t.*, a.username author FROM tickets t JOIN users a ON a.id = t.author_id WHERE t.id = ?', Number(targetId));
      if (!t) return;
      for (const m of teamChats((m) => isTeam(m) && m.id !== actorId)) {
        const l = userLang(m);
        const rows = [[...(t.assignee_id ? [] : [{ text: T[l].ticketTake, callback_data: `tk:take:${t.id}` }]), urlBtn(T[l].ticketOpen, `/admin/tickets/${t.id}`)]];
        deliver(m.telegram_id, T[l].ticket(ticketView(t, l)), { reply_markup: { inline_keyboard: rows } }, imgFor('ticket', l));
      }
    } else if (action === 'ticket.commented' || action === 'ticket.assigned' || action === 'ticket.status') {
      ticketEvent(action, { actorId, targetId, meta });
    } else if (action === 'abm.withdraw_requested') {
      const w = db.get('SELECT w.*, u.username FROM withdrawals w JOIN users u ON u.id = w.user_id WHERE w.id = ?', Number(targetId));
      if (!w) return;
      for (const m of teamChats(isAdmin)) {
        const l = userLang(m);
        deliver(m.telegram_id, T[l].withdrawal({ id: w.id, user: w.username, amount: fmt(l).units(w.amount), address: w.address ?? meta?.address ?? '—' }),
          { reply_markup: { inline_keyboard: [[urlBtn(T[l].withdrawalsBtn, '/admin/withdrawals')]] } }, imgFor('admin', l));
      }
    } else if (action === 'reward.weekly_draw') {
      const d = db.get('SELECT * FROM reward_draws WHERE id = ?', Number(targetId));
      if (d) broadcast((l) => ({ text: T[l].rewardDone({ winners: d.winners, eligible: d.eligible, total: fmt(l).units(d.total) }), img: 'reward', rows: [[urlBtn(T[l].openForum, '/')]] }));
    }
  }

  /** Рассылка всем чатам, подписанным на новости. */
  async function broadcast(build) {
    const chats = db.all('SELECT chat_id, lang FROM tg_chats WHERE news = 1');
    for (const c of chats) {
      const l = c.lang === 'en' ? 'en' : 'ru';
      const m = build(l);
      await deliver(c.chat_id, m.text, m.rows ? { reply_markup: { inline_keyboard: m.rows } } : {}, imgFor(m.img, l));
      await sleep(injectedApi ? 0 : 50); // не больше ~20 сообщений в секунду
    }
    return chats.length;
  }

  // ---------- Сеть Abium ----------
  const labelOf = (addr, x) => {
    if (!addr) return '—';
    const a = String(addr).toLowerCase();
    const lbl = chain?.labels?.[a];
    if (lbl) return escHtml(lbl);
    const owner = db.get('SELECT username FROM users WHERE lower(wallet_address) = ?', a);
    return owner ? `@${escHtml(owner.username)}` : `<code>${x.short(a)}</code>`;
  };
  const rpc = (m, p = []) => chain.rpc(m, p);
  const explorerRow = (l, path) => [urlBtn(T[l].explorer, path)];
  const chainMenuRows = (l) => {
    const b = T[l].chainBtn; const c = (k) => ({ text: b[k], callback_data: `c:${k}` });
    return [[c('block'), c('blocks')], [c('txs'), c('gas')], [c('supply'), c('chart')], [c('node'), c('rpc')]];
  };
  // Любой запрос к ноде: без сети или при ошибке — понятный ответ вместо исключения
  const safeChain = async (l, fn) => {
    if (!native()) return { text: T[l].netOff, img: 'netBad' };
    try { return await fn(); } catch (e) { logger.warn?.(`[telegram] сеть: ${e.message}`); return { text: T[l].netErr, img: 'netBad' }; }
  };

  async function netView(l) {
    return safeChain(l, async () => {
      const x = fmt(l);
      const s = await rpc('abium_status');
      const ago = Math.round(Date.now() / 1000 - s.headTimestamp);
      return ago > 60 ? { text: T[l].netStale(s, ago, x), img: 'netBad' } : { text: T[l].net(s, x), img: 'net', rows: [[{ text: T[l].chainBtn.block, callback_data: 'c:block' }, urlBtn(T[l].explorer, '/network')]] };
    });
  }
  async function blockView(l, n = null) {
    const x = fmt(l);
    const head = Number(await rpc('eth_blockNumber'));
    const num = n == null ? head : Number(n);
    if (!Number.isSafeInteger(num) || num < 0 || num > head) return { text: T[l].blockNone, img: 'netBad' };
    const b = await rpc('eth_getBlockByNumber', [`0x${num.toString(16)}`, false]);
    if (!b) return { text: T[l].blockNone, img: 'netBad' };
    const gasUsed = Number(b.gasUsed), gasLimit = Number(b.gasLimit);
    const view = { number: num, hash: b.hash, timestamp: Number(b.timestamp), txs: b.transactions?.length ?? 0, gasUsed, gasLimit,
      gasPct: gasLimit ? ((gasUsed / gasLimit) * 100).toFixed(1) : '0', baseFee: b.baseFeePerGas ?? '0', size: Number(b.size ?? 0), miner: labelOf(b.miner, x) };
    const nav = [...(num > 0 ? [{ text: T[l].prev, callback_data: `b:${num - 1}` }] : []), ...(num < head ? [{ text: T[l].next, callback_data: `b:${num + 1}` }, { text: T[l].latest, callback_data: 'b:latest' }] : [])];
    return { text: T[l].block(view, x), img: 'block', rows: [...(nav.length ? [nav] : []), explorerRow(l, `/network/block/${num}`)] };
  }
  async function txView(l, hash) {
    const x = fmt(l);
    const [tx, rc] = await Promise.all([rpc('eth_getTransactionByHash', [hash]), rpc('eth_getTransactionReceipt', [hash])]);
    if (!tx) return { text: T[l].txNone, img: 'error' };
    const head = Number(await rpc('eth_blockNumber'));
    const block = tx.blockNumber == null ? null : Number(tx.blockNumber);
    const to = tx.to ? labelOf(tx.to, x) : rc?.contractAddress ? `${l === 'en' ? 'new contract' : 'новый контракт'} ${labelOf(rc.contractAddress, x)}` : '—';
    const view = { hash, from: labelOf(tx.from, x), to, value: tx.value, ok: rc ? Number(rc.status) === 1 : null,
      fee: rc ? (BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice ?? tx.gasPrice ?? 0)).toString() : null,
      block, conf: block == null ? 0 : head - block + 1, nonce: Number(tx.nonce), method: tx.input && tx.input.length >= 10 ? tx.input.slice(0, 10) : '' };
    return { text: T[l].tx(view, x), img: 'tx', rows: [[...(block != null ? [{ text: `#${block}`, callback_data: `b:${block}` }] : []), urlBtn(T[l].explorer, `/network/tx/${hash}`)]] };
  }
  async function addressView(l, addr, chatId) {
    const x = fmt(l);
    const a = String(addr).toLowerCase();
    const [info, txs] = await Promise.all([rpc('abium_addressInfo', [a]), rpc('abium_addressTxs', [a, 4, 0])]);
    const owner = db.get('SELECT username FROM users WHERE lower(wallet_address) = ?', a)?.username ?? null;
    const recent = (txs ?? []).map((t) => T[l].addrTx(t, t.to_addr === a ? 'in' : t.from_addr === a ? 'out' : '', x));
    const watching = chatId != null && db.get('SELECT 1 FROM tg_watch WHERE chat_id = ? AND address = ?', String(chatId), a);
    return {
      text: T[l].address({ ...info, label: info.label || chain?.labels?.[a] || null, owner, recent }, x), img: 'address',
      rows: [[{ text: watching ? T[l].unwatch : T[l].watch, callback_data: `w:${watching ? 'del' : 'add'}:${a}` }, urlBtn(T[l].explorer, `/network/address/${a}`)]],
    };
  }
  async function chainView(l, what) {
    if (what === 'menu') return { text: T[l].chainMenu, img: 'chain', rows: chainMenuRows(l) };
    return safeChain(l, async () => {
      const x = fmt(l);
      if (what === 'block') return blockView(l);
      if (what === 'blocks') {
        const rows = await rpc('abium_recentBlocks', [6]);
        return { text: T[l].blocks(rows, x), img: 'chain', rows: [rows.slice(0, 3).map((b) => ({ text: `#${b.number}`, callback_data: `b:${b.number}` })), explorerRow(l, '/network')] };
      }
      if (what === 'txs') {
        const rows = await rpc('abium_recentTxs', [6]);
        return { text: T[l].txs(rows, x), img: 'chain', rows: [...rows.slice(0, 3).map((t) => [urlBtn(x.short(t.hash), `/network/tx/${t.hash}`)]), explorerRow(l, '/network')] };
      }
      if (what === 'chart') {
        const days = await rpc('abium_txChart', [7]);
        const max = Math.max(1, ...days.map((d) => d.txs));
        const rows = days.map((d) => `${d.d.slice(5)} ${'█'.repeat(Math.round((d.txs / max) * 12)).padEnd(12, '·')} ${d.txs}`);
        return { text: T[l].chart(rows.length ? rows : ['—']), img: 'chain', rows: [explorerRow(l, '/network')] };
      }
      if (what === 'rpc') return { text: T[l].rpc(chain.publicInfo(), `${site}/rpc`), img: 'rpc', rows: [[urlBtn(T[l].rpcBtn, '/network')], [urlBtn('RPC', '/rpc')]] };
      const s = await rpc('abium_status');
      if (what === 'gas') return { text: T[l].gas(s, x), img: 'chain' };
      if (what === 'supply') return { text: T[l].supply(s, x), img: 'chain' };
      if (what === 'node') return { text: T[l].node({ ...s, validatorLabel: labelOf(s.validator, x) }, x), img: 'chain' };
      return { text: T[l].chainMenu, img: 'chain', rows: chainMenuRows(l) };
    });
  }

  // ---------- Слежение за адресами ----------
  async function addWatch(chatId, addr) {
    const a = addr.toLowerCase();
    if (db.get('SELECT 1 FROM tg_watch WHERE chat_id = ? AND address = ?', String(chatId), a)) return 'ok';
    if (db.get('SELECT COUNT(*) c FROM tg_watch WHERE chat_id = ?', String(chatId)).c >= WATCH_LIMIT) return 'limit';
    const head = native() ? Number(await rpc('eth_blockNumber').catch(() => 0)) : 0;
    db.run('INSERT INTO tg_watch(chat_id, address, last_block, created_at) VALUES (?, ?, ?, ?)', String(chatId), a, head, now());
    return 'ok';
  }
  const removeWatch = (chatId, addr) => db.run('DELETE FROM tg_watch WHERE chat_id = ? AND address = ?', String(chatId), addr.toLowerCase()).changes > 0;
  const watchedBy = (chatId) => db.all('SELECT address FROM tg_watch WHERE chat_id = ? ORDER BY created_at', String(chatId)).map((r) => r.address);

  /** Новые транзакции по адресам, за которыми следят чаты. */
  async function pollWatch() {
    if (!native()) return;
    const byAddr = new Map();
    for (const r of db.all('SELECT * FROM tg_watch')) { if (!byAddr.has(r.address)) byAddr.set(r.address, []); byAddr.get(r.address).push(r); }
    for (const [a, watchers] of byAddr) {
      const minBlock = Math.min(...watchers.map((w) => w.last_block));
      const txs = (await rpc('abium_addressTxs', [a, 20, 0]).catch(() => [])).filter((t) => t.block_number > minBlock).reverse();
      if (!txs.length) continue;
      for (const w of watchers) {
        const fresh = txs.filter((t) => t.block_number > w.last_block);
        if (!fresh.length) continue;
        db.run('UPDATE tg_watch SET last_block = ? WHERE chat_id = ? AND address = ?', Math.max(...fresh.map((t) => t.block_number)), w.chat_id, a);
        const l = langOf(userByChat(w.chat_id), null, w.chat_id);
        const x = fmt(l);
        for (const t of fresh.slice(0, 3)) {
          const dir = t.to_addr === a ? 'in' : t.from_addr === a ? 'out' : '';
          const peer = labelOf(dir === 'in' ? t.from_addr : t.to_addr || t.contract_addr, x);
          await deliver(w.chat_id, T[l].watchTx(a, t, dir, peer, x), { reply_markup: { inline_keyboard: [[urlBtn(T[l].explorer, `/network/tx/${t.hash}`)]] } }, imgFor('watchTx', l));
        }
        if (fresh.length > 3) await deliver(w.chat_id, T[l].watchMore(fresh.length - 3), { reply_markup: { inline_keyboard: [explorerRow(l, `/network/address/${a}`)] } }, imgFor('address', l));
      }
    }
  }

  // ---------- Новости и сбои сети: фоновые проверки ----------
  const state = (k) => db.get('SELECT v FROM tg_state WHERE k = ?', k)?.v ?? null;
  const setState = (k, v) => db.run('INSERT INTO tg_state(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, String(v));
  const NEWS_SQL = `SELECT t.id, t.title, t.slug, t.created_at, u.username author, p.body_md FROM threads t
    JOIN categories c ON c.id = t.category_id JOIN users u ON u.id = t.user_id LEFT JOIN posts p ON p.thread_id = t.id AND p.is_first = 1
    WHERE c.slug = 'news' AND t.deleted = 0`;
  const threadPath = (t) => `/forum/t/${t.id}${t.slug ? `/${t.slug}` : ''}`;
  const cut = (s, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

  /** Новая тема в «Новостях» — рассылка подписчикам. В первый запуск запоминаем последнюю, старые не шлём. */
  async function pollNews() {
    const last = state('news_last_id');
    const maxId = db.get("SELECT MAX(t.id) m FROM threads t JOIN categories c ON c.id = t.category_id WHERE c.slug = 'news'").m ?? 0;
    if (last == null) { setState('news_last_id', maxId); return 0; }
    const fresh = db.all(`${NEWS_SQL} AND t.id > ? ORDER BY t.id LIMIT 3`, Number(last));
    let sent = 0;
    for (const t of fresh) {
      setState('news_last_id', t.id); // сначала отмечаем: при сбое посреди рассылки новость не уйдёт повторно
      sent += await broadcast((l) => ({ text: T[l].newsPost({ title: t.title, author: t.author, excerpt: plain(t.body_md, 500) }), img: 'news', rows: [[urlBtn(T[l].read, threadPath(t))]] }));
    }
    return sent;
  }

  /** Тревога администраторам, если сеть перестала выпускать блоки, и сообщение, когда она снова работает. */
  async function pollNetwork() {
    if (!native()) return;
    const alarmed = state('net_alarm') === '1';
    let s = null; let err = null;
    try { s = await rpc('abium_status'); } catch (e) { err = e.message || 'error'; }
    const ago = s ? Math.round(Date.now() / 1000 - s.headTimestamp) : null;
    if (!alarmed && (err || ago > 180)) {
      setState('net_alarm', '1');
      for (const m of teamChats(isAdmin)) { const l = userLang(m); await deliver(m.telegram_id, err ? T[l].netAlarmRpc(err) : T[l].netAlarm(ago, fmt(l).n(s.height)), {}, imgFor('alarm', l)); }
    } else if (alarmed && s && ago < 60) {
      setState('net_alarm', '0');
      for (const m of teamChats(isAdmin)) { const l = userLang(m); await deliver(m.telegram_id, T[l].netBack(fmt(l).n(s.height)), {}, imgFor('net', l)); }
    }
  }

  // ---------- Сайт ----------
  function newsView(l) {
    const x = fmt(l);
    const rows = db.all(`${NEWS_SQL} ORDER BY t.id DESC LIMIT 5`);
    return { text: T[l].news(rows.map((t) => ({ ...t, date: x.date(t.created_at) }))), img: 'news',
      rows: [...rows.map((t) => [urlBtn(cut(t.title), threadPath(t))]), [urlBtn(T[l].allNews, '/forum/c/news')]] };
  }
  function topView(l) {
    const rows = db.all(`SELECT t.id, t.title, t.slug, t.reply_count, t.views, c.title category FROM threads t JOIN categories c ON c.id = t.category_id
      WHERE t.deleted = 0 AND c.is_hidden = 0 AND c.min_abm = 0 AND t.last_post_at > ? ORDER BY (t.reply_count * 5 + t.views) DESC LIMIT 5`, now() - 7 * 86400_000);
    const tr = (s) => (l === 'en' ? translate(s) : s);
    return { text: T[l].top(rows.map((t) => ({ ...t, category: tr(t.category) }))), img: 'top',
      rows: [...rows.map((t) => [urlBtn(cut(t.title), threadPath(t))]), [urlBtn(T[l].openForum, '/forum')]] };
  }
  function statsView(l) {
    const day = now() - 86400_000;
    const c = (sql, ...p) => db.get(sql, ...p).c;
    const s = {
      users: c("SELECT COUNT(*) c FROM users WHERE is_system = 0 AND status = 'active'"),
      online: c('SELECT COUNT(*) c FROM users WHERE is_system = 0 AND last_seen_at > ?', now() - 15 * 60_000),
      newUsers: c('SELECT COUNT(*) c FROM users WHERE is_system = 0 AND created_at > ?', day),
      threads: c('SELECT COUNT(*) c FROM threads WHERE deleted = 0'),
      posts: c('SELECT COUNT(*) c FROM posts WHERE deleted = 0'),
      posts24h: c('SELECT COUNT(*) c FROM posts WHERE deleted = 0 AND created_at > ?', day),
    };
    return { text: T[l].stats(s, fmt(l)), img: 'stats', rows: [[urlBtn(T[l].openForum, '/forum')]] };
  }
  function profileView(l, u) {
    const x = fmt(l);
    const level = levelOf(u.reputation, u);
    return { text: T[l].profile({ username: u.username, display: u.display_name, level: { ...level, title: l === 'en' ? translate(level.title) : level.title },
      posts: u.post_count, threads: u.thread_count, rep: u.reputation, balance: x.units(u.balance), since: x.date(u.created_at) }, x), img: 'me',
    rows: [[urlBtn(T[l].profileBtn, `/u/${encodeURIComponent(u.username)}`)]] };
  }
  const balanceView = (l, u) => ({ text: T[l].balance(u.username, fmt(l).units(u.balance), u.wallet_address || ''), img: 'balance', rows: [[urlBtn(T[l].walletBtn, '/me/wallet')]] });
  async function walletView(l, u, chatId) {
    if (!u.wallet_address) return { text: T[l].noWallet, img: 'wallet', rows: [[urlBtn(T[l].walletBtn, '/me/wallet')]] };
    const a = u.wallet_address.toLowerCase();
    const info = native() ? await rpc('abium_addressInfo', [a]).catch(() => null) : null;
    const watching = Boolean(db.get('SELECT 1 FROM tg_watch WHERE chat_id = ? AND address = ?', String(chatId), a));
    return { text: T[l].wallet({ address: u.wallet_address, chain: info?.balance ?? null, txCount: info?.txCount ?? null, site: fmt(l).units(u.balance), watching }, fmt(l)), img: 'wallet',
      rows: [[{ text: watching ? T[l].unwatch : T[l].watch, callback_data: `w:${watching ? 'del' : 'add'}:${a}` }, urlBtn(T[l].explorer, `/network/address/${a}`)], [urlBtn(T[l].walletBtn, '/me/wallet')]] };
  }
  function notifsView(l, u) {
    const x = fmt(l);
    const rows = db.all('SELECT text, created_at, read_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 5', u.id)
      .map((n) => ({ text: noEmoji(l === 'en' ? translate(n.text) : n.text), ago: x.agoMs(n.created_at), unread: !n.read_at }));
    const unread = db.get('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND read_at IS NULL', u.id).c;
    return { text: T[l].notifs(rows, unread), img: 'notify', rows: [[urlBtn(T[l].notifsBtn, '/me/notifications')]] };
  }
  function rewardView(l, u) {
    const x = fmt(l);
    const d = db.get('SELECT * FROM reward_draws ORDER BY id DESC LIMIT 1');
    const mine = u ? db.get('SELECT COALESCE(SUM(amount), 0) s FROM reward_winners WHERE user_id = ?', u.id).s : null;
    return { text: T[l].reward({ next: x.dateTime(nextDrawMoment(now())), last: d && { date: x.date(d.created_at), winners: d.winners, eligible: d.eligible, total: x.units(d.total) }, mine: mine == null ? null : x.units(mine) }, x),
      img: 'reward', rows: [[urlBtn(T[l].openForum, '/')]] };
  }
  function ticketsView(l, u) {
    const open = Object.values(STATUS).filter((s) => s.open).map((s) => `'${s.key}'`).join(',');
    const fresh = db.all("SELECT * FROM tickets WHERE status = 'new' AND assignee_id IS NULL ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, id DESC LIMIT 5");
    const mine = db.all(`SELECT * FROM tickets WHERE assignee_id = ? AND status IN (${open}) ORDER BY updated_at DESC LIMIT 5`, u.id);
    const v = (t) => ({ ...ticketView(t, l), title: cut(t.title, 50) });
    return { text: T[l].tickets(fresh.map(v), mine.map(v)), img: 'ticket',
      rows: [...fresh.slice(0, 4).map((t) => [{ text: T[l].take(ticketCode(t.id)), callback_data: `tk:take:${t.id}` }, urlBtn(ticketCode(t.id), `/admin/tickets/${t.id}`)]), [urlBtn(T[l].allTickets, '/admin/tickets')]] };
  }
  async function adminView(l, u) {
    const net = await netView(l);
    const c = (sql, ...p) => db.get(sql, ...p).c;
    let overdue = 0;
    try { overdue = isTeam(u) && tickets?.summary ? tickets.summary(u).overdue : 0; } catch { /* без тикетов — 0 */ }
    const a = {
      tickets: c("SELECT COUNT(*) c FROM tickets WHERE status = 'new'"), overdue,
      reports: c("SELECT COUNT(*) c FROM reports WHERE status = 'open'") + c("SELECT COUNT(*) c FROM user_reports WHERE status = 'open'"),
      withdrawals: isAdmin(u) ? c("SELECT COUNT(*) c FROM withdrawals WHERE status = 'pending'") : null,
      newUsers: c('SELECT COUNT(*) c FROM users WHERE is_system = 0 AND created_at > ?', now() - 86400_000),
      net: stripTags(net.text.split('\n')[0]),
    };
    const rows = [[...(isTeam(u) ? [urlBtn(T[l].allTickets, '/admin/tickets')] : []), ...(isStaff(u) ? [urlBtn(T[l].reportsBtn, '/admin/reports')] : [])]];
    if (isAdmin(u)) rows.push([urlBtn(T[l].withdrawalsBtn, '/admin/withdrawals')]);
    return { text: T[l].admin(a), img: 'admin', rows: rows.filter((r) => r.length) };
  }
  function settingsView(l, u, chatId) {
    const c = chatRow(chatId);
    const s = { news: c ? Boolean(c.news) : true, linked: Boolean(u), site: Boolean(u?.telegram_site), sec: Boolean(u?.telegram_notify),
      wallet: u?.wallet_address ? Boolean(db.get('SELECT 1 FROM tg_watch WHERE chat_id = ? AND address = ?', String(chatId), u.wallet_address.toLowerCase())) : null,
      team: isTeam(u) || isAdmin(u), tickets: Boolean(u?.telegram_tickets) };
    const b = T[l].setBtn; const btn = (k) => ({ text: b[k], callback_data: `set:${k}` });
    const rows = [[btn('news'), ...(s.linked ? [btn('site')] : [])], ...(s.linked ? [[btn('sec'), ...(s.wallet != null ? [btn('wallet')] : [])]] : []), ...(s.team ? [[btn('tickets')]] : []), [btn('lang')]];
    return { text: T[l].settings(s), img: 'settings', rows };
  }
  const langPicker = (chatId, l) => send(chatId, T[l].lang, { reply_markup: { inline_keyboard: [[{ text: 'Русский', callback_data: 'lang:ru' }, { text: 'English', callback_data: 'lang:en' }]] } }, imgFor('lang', l));

  // ---------- Входящие сообщения ----------
  async function onStart(msg, payload) {
    const chatId = msg.chat.id;
    const from = msg.from || {};
    let u = userByChat(chatId);
    const l = langOf(u, from, chatId);
    touchChat(chatId, l);
    if (payload.startsWith('link_')) {
      const row = db.get('SELECT * FROM tg_link_tokens WHERE token_hash = ? AND expires_at > ?', sha(payload.slice(5)), now());
      if (!row) return reply(chatId, l, u, 'error', T[l].linkBad);
      if (u && u.id !== row.user_id) return reply(chatId, l, u, 'error', T[l].linkBusy);
      db.run('DELETE FROM tg_link_tokens WHERE token_hash = ?', row.token_hash);
      // один аккаунт — один Telegram: старый чат этого аккаунта отвязывается
      db.run('UPDATE users SET telegram_id = ?, telegram_username = ?, telegram_lang = ?, telegram_notify = 1 WHERE id = ?',
        String(chatId), from.username ? String(from.username).slice(0, 64) : null, l, row.user_id);
      audit.log('telegram.linked', { actorId: row.user_id, targetType: 'user', targetId: row.user_id, meta: { tg: from.username || null } });
      u = userByChat(chatId);
      if (u.wallet_address) await addWatch(chatId, u.wallet_address); // переводы по своему кошельку — сразу
      return reply(chatId, l, u, 'linked', T[l].linked(u.username));
    }
    if (payload.startsWith('login_')) {
      const r = db.get("SELECT * FROM tg_logins WHERE token_hash = ? AND status = 'pending' AND expires_at > ?", sha(payload.slice(6)), now());
      if (!r) return reply(chatId, l, u, 'error', T[l].loginBad);
      if (!u) return reply(chatId, l, u, 'notLinked', T[l].loginNoAcc);
      return send(chatId, T[l].loginAsk(u.username, ipLine(r.ip, l), shortUa(r.ua, l)), {
        reply_markup: { inline_keyboard: [[{ text: T[l].loginYes, callback_data: `login:ok:${r.id}` }, { text: T[l].loginNo, callback_data: `login:no:${r.id}` }]] },
      }, imgFor('login', l));
    }
    return u ? reply(chatId, l, u, 'help', T[l].help(isTeam(u), isAdmin(u))) : reply(chatId, l, u, 'welcome', T[l].welcome(site));
  }

  async function onMessage(msg) {
    if (msg.chat?.type !== 'private' || typeof msg.text !== 'string') return;
    const text = msg.text.trim();
    const chatId = msg.chat.id;
    const m = text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/);
    if (m) return onStart(msg, m[1] || '');
    const u = userByChat(chatId);
    const button = ACTIONS[text];
    // Нажатая кнопка сама говорит, на каком языке клавиатура: отвечаем на нём же и запоминаем.
    let l = langOf(u, msg.from, chatId);
    touchChat(chatId, l);
    if (button && button.lang !== l) { l = button.lang; setLang(chatId, u, l); }
    await refreshKeyboard(chatId, l, u);
    const [, cmdRaw = '', arg = ''] = text.match(/^\/(\w+)(?:@\w+)?(?:\s+(.+))?$/) ?? [];
    let cmd = button?.cmd || cmdRaw.toLowerCase();
    let a = arg.trim();
    // Без команды: номер блока, хеш транзакции или адрес
    if (!cmd) {
      if (isHash(text)) { cmd = 'tx'; a = text; } else if (isAddr(text)) { cmd = 'address'; a = text; } else if (/^#?\d{1,12}$/.test(text)) { cmd = 'block'; a = text.replace('#', ''); }
    }
    const needUser = () => (u ? null : reply(chatId, l, u, 'notLinked', T[l].notLinked));
    const bad = (key) => show(chatId, l, { text: T[l][key], img: 'error' });
    switch (cmd) {
      case 'help': return reply(chatId, l, u, 'help', T[l].help(isTeam(u), isAdmin(u)));
      case 'menu': return show(chatId, l, menuView(l, u));
      case 'lang': case 'language': return langPicker(chatId, l);
      case 'net': case 'status': case 'network': return show(chatId, l, await netView(l));
      case 'chain': case 'explorer': return show(chatId, l, await chainView(l, 'menu'));
      case 'blocks': case 'txs': case 'gas': case 'supply': case 'chart': case 'node': case 'rpc': return show(chatId, l, await chainView(l, cmd));
      case 'block': return show(chatId, l, await safeChain(l, () => blockView(l, /^\d+$/.test(a) ? Number(a) : null)));
      case 'tx': return isHash(a) ? show(chatId, l, await safeChain(l, () => txView(l, a))) : bad('txNone');
      case 'address': case 'addr': return isAddr(a) ? show(chatId, l, await safeChain(l, () => addressView(l, a, chatId))) : bad('badAddress');
      case 'watch': {
        if (!a) return show(chatId, l, { text: T[l].watchList(watchedBy(chatId)), img: 'address' });
        if (!isAddr(a)) return bad('badAddress');
        const r = await addWatch(chatId, a);
        return show(chatId, l, { text: r === 'limit' ? T[l].watchLimit : T[l].watchAdded(a.toLowerCase()), img: 'address' });
      }
      case 'watchlist': return show(chatId, l, { text: T[l].watchList(watchedBy(chatId)), img: 'address' });
      case 'unwatch': if (!isAddr(a)) return bad('badAddress'); removeWatch(chatId, a); return show(chatId, l, { text: T[l].watchRemoved(a.toLowerCase()), img: 'address' });
      case 'news': return show(chatId, l, newsView(l));
      case 'top': case 'forum': return show(chatId, l, topView(l));
      case 'stats': return show(chatId, l, statsView(l));
      case 'reward': case 'rewards': return show(chatId, l, rewardView(l, u));
      case 'settings': return show(chatId, l, settingsView(l, u, chatId));
      case 'balance': return needUser() ?? show(chatId, l, balanceView(l, u));
      case 'me': case 'profile': return needUser() ?? show(chatId, l, profileView(l, u));
      case 'wallet': return needUser() ?? show(chatId, l, await walletView(l, u, chatId));
      case 'notifications': return needUser() ?? show(chatId, l, notifsView(l, u));
      case 'notify': {
        if (!u) return needUser();
        setNotify(u.id, !u.telegram_notify);
        return reply(chatId, l, u, 'notify', u.telegram_notify ? T[l].notifyOff : T[l].notifyOn);
      }
      case 'tickets': return needUser() ?? (isTeam(u) ? show(chatId, l, ticketsView(l, u)) : reply(chatId, l, u, 'error', T[l].noAccess));
      case 'admin': return needUser() ?? (isAdmin(u) ? show(chatId, l, await adminView(l, u)) : reply(chatId, l, u, 'error', T[l].noAccessAdmin));
      case 'unlink': {
        if (!u) return needUser();
        return send(chatId, T[l].unlinkAsk, { reply_markup: { inline_keyboard: [[{ text: T[l].unlinkYes, callback_data: 'unlink:yes' }, { text: T[l].unlinkNo, callback_data: 'unlink:no' }]] } }, imgFor('unlink', l));
      }
      default: return reply(chatId, l, u, 'unknown', T[l].unknown);
    }
  }

  async function onCallback(q) {
    const chatId = q.message?.chat?.id;
    const data = String(q.data || '');
    const answer = (text) => api('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text: stripTags(text).slice(0, 190) } : {}) }).catch(() => {});
    // сообщения бота — картинки, поэтому меняем подпись; у старых текстовых сообщений — текст
    const edit = (text, markup) => api(q.message?.photo ? 'editMessageCaption' : 'editMessageText', {
      chat_id: chatId, message_id: q.message.message_id, ...(q.message?.photo ? { caption: text } : { text }), parse_mode: 'HTML', ...(markup ? { reply_markup: markup } : {}),
    }).catch(() => {});
    const editKeyboard = (map) => {
      const kb = q.message?.reply_markup?.inline_keyboard;
      if (!kb) return null;
      return api('editMessageReplyMarkup', { chat_id: chatId, message_id: q.message.message_id, reply_markup: { inline_keyboard: map(kb) } }).catch(() => {});
    };
    if (!chatId || q.from?.id !== chatId) return answer();
    let u = userByChat(chatId);
    let l = langOf(u, q.from, chatId);
    if (data.startsWith('lang:')) {
      l = data === 'lang:en' ? 'en' : 'ru';
      setLang(chatId, u, l);
      u = userByChat(chatId);
      await answer();
      await edit(T[l].langSet);
      // новая клавиатура приходит вместе со справкой на выбранном языке
      return u ? reply(chatId, l, u, 'help', T[l].help(isTeam(u), isAdmin(u))) : reply(chatId, l, u, 'welcome', T[l].welcome(site));
    }
    // кнопка из «Меню» — как будто нажали команду
    const mm = data.match(/^m:(\w+)$/);
    if (mm) { await answer(); return onMessage({ chat: { id: chatId, type: 'private' }, from: q.from, text: `/${mm[1] === 'top' ? 'forum' : mm[1]}` }); }
    const cm = data.match(/^c:(\w+)$/);
    if (cm) { await answer(); return show(chatId, l, await chainView(l, cm[1])); }
    const bm = data.match(/^b:(\d+|latest)$/);
    if (bm) { await answer(); return show(chatId, l, await safeChain(l, () => blockView(l, bm[1] === 'latest' ? null : Number(bm[1])))); }
    const wm = data.match(/^w:(add|del):(0x[0-9a-f]{40})$/);
    if (wm) {
      if (wm[1] === 'add') { const r = await addWatch(chatId, wm[2]); await answer(r === 'limit' ? T[l].watchLimit : T[l].watchAdded(wm[2])); } else { removeWatch(chatId, wm[2]); await answer(T[l].watchRemoved(wm[2])); }
      const on = Boolean(db.get('SELECT 1 FROM tg_watch WHERE chat_id = ? AND address = ?', String(chatId), wm[2]));
      return editKeyboard((kb) => kb.map((row) => row.map((b) => (b.callback_data?.startsWith('w:') ? { text: on ? T[l].unwatch : T[l].watch, callback_data: `w:${on ? 'del' : 'add'}:${wm[2]}` } : b))));
    }
    const sm = data.match(/^set:(\w+)$/);
    if (sm) {
      const k = sm[1];
      if (k === 'lang') { await answer(); return langPicker(chatId, l); }
      if (k === 'news') { touchChat(chatId, l); db.run('UPDATE tg_chats SET news = 1 - news WHERE chat_id = ?', String(chatId)); }
      else if (u && k === 'site') db.run('UPDATE users SET telegram_site = 1 - telegram_site WHERE id = ?', u.id);
      else if (u && k === 'sec') db.run('UPDATE users SET telegram_notify = 1 - telegram_notify WHERE id = ?', u.id);
      else if (u && k === 'tickets') db.run('UPDATE users SET telegram_tickets = 1 - telegram_tickets WHERE id = ?', u.id);
      else if (u?.wallet_address && k === 'wallet') { if (!removeWatch(chatId, u.wallet_address)) await addWatch(chatId, u.wallet_address); }
      u = userByChat(chatId);
      await answer();
      const v = settingsView(l, u, chatId);
      return edit(v.text, { inline_keyboard: v.rows });
    }
    const tm = data.match(/^tk:take:(\d+)$/);
    if (tm) {
      if (!u || !isTeam(u) || !tickets) return answer(T[l].noAccess);
      const t = db.get('SELECT t.id, t.assignee_id, s.username assignee FROM tickets t LEFT JOIN users s ON s.id = t.assignee_id WHERE t.id = ?', Number(tm[1]));
      if (!t) return answer();
      if (t.assignee_id && t.assignee_id !== u.id) return answer(T[l].ticketTakenBy(ticketCode(t.id), t.assignee));
      try { tickets.assign(u, t.id, u.id); } catch (e) { return answer(l === 'en' ? translate(e.message) : e.message); }
      await answer(T[l].ticketTaken(ticketCode(t.id)));
      return editKeyboard((kb) => kb.map((row) => row.filter((b) => b.callback_data !== data)).filter((row) => row.length));
    }
    if (data === 'unlink:yes' && u) { unlink(u.id); await answer(); return edit(T[l].unlinked); }
    if (data === 'unlink:no') { await answer(); return edit(T[l].cancelled); }
    const lm = data.match(/^login:(ok|no):(\d+)$/);
    if (lm) {
      const r = db.get("SELECT * FROM tg_logins WHERE id = ? AND status = 'pending' AND expires_at > ?", Number(lm[2]), now());
      if (!r || !u) { await answer(); return edit(T[l].loginBad); }
      const ok = lm[1] === 'ok';
      db.run('UPDATE tg_logins SET status = ?, user_id = ? WHERE id = ? AND status = ?', ok ? 'approved' : 'denied', u.id, r.id, 'pending');
      audit.log(ok ? 'telegram.login_approved' : 'telegram.login_denied', { actorId: u.id, targetType: 'user', targetId: u.id, ip: r.ip });
      await answer();
      return edit(ok ? T[l].loginOk : T[l].loginDenied);
    }
    return answer();
  }

  async function handleUpdate(up) {
    try {
      if (up.message) await onMessage(up.message);
      else if (up.callback_query) await onCallback(up.callback_query);
    } catch (e) { logger.warn?.(`[telegram] обработка: ${e.message}`); }
  }

  // ---------- Запуск ----------
  const COMMANDS = {
    ru: [['status', 'Состояние сети Abium'], ['block', 'Блок: /block или /block 123'], ['tx', 'Транзакция по хешу'], ['address', 'Адрес 0x…'], ['gas', 'Газ и комиссии'], ['supply', 'Эмиссия ABM'],
      ['watch', 'Следить за адресом'], ['news', 'Новости сайта'], ['top', 'Обсуждаемое на форуме'], ['me', 'Мой профиль'], ['balance', 'Баланс ABM'], ['wallet', 'Кошелёк'],
      ['notifications', 'Уведомления сайта'], ['reward', 'ABM Reward'], ['stats', 'Сайт в цифрах'], ['settings', 'Настройки'], ['tickets', 'Тикеты (команда)'], ['admin', 'Сводка (команда)'], ['help', 'Все команды']],
    en: [['status', 'Abium network status'], ['block', 'Block: /block or /block 123'], ['tx', 'Transaction by hash'], ['address', 'Address 0x…'], ['gas', 'Gas and fees'], ['supply', 'ABM supply'],
      ['watch', 'Watch an address'], ['news', 'Site news'], ['top', 'Trending on the forum'], ['me', 'My profile'], ['balance', 'ABM balance'], ['wallet', 'Wallet'],
      ['notifications', 'Site notifications'], ['reward', 'ABM Reward'], ['stats', 'Site in numbers'], ['settings', 'Settings'], ['tickets', 'Tickets (team)'], ['admin', 'Overview (team)'], ['help', 'All commands']],
  };
  async function init() {
    if (!enabled) return false;
    const me = await api('getMe');
    botName = me.username;
    // уже привязанные аккаунты получают новости по умолчанию
    db.run("INSERT OR IGNORE INTO tg_chats(chat_id, lang) SELECT telegram_id, COALESCE(telegram_lang, 'ru') FROM users WHERE telegram_id IS NOT NULL");
    return true;
  }
  /** После обновления бота у всех чатов появляется новая клавиатура — без нажатия /start. */
  async function refreshAllKeyboards() {
    let n = 0;
    for (const c of db.all('SELECT chat_id, lang FROM tg_chats')) {
      const u = userByChat(c.chat_id);
      const l = langOf(u, null, c.chat_id);
      if (c.kb === kbSig(l, u)) continue;
      try { await refreshKeyboard(c.chat_id, l, u); n++; } catch (e) { if (e.code === 403) db.run('UPDATE tg_chats SET news = 0, kb = ? WHERE chat_id = ?', kbSig(l, u), c.chat_id); }
      await sleep(injectedApi ? 0 : 60);
    }
    return n;
  }
  function every(ms, fn) {
    let busy = false;
    timers.push(setInterval(async () => {
      if (busy || !running) return;
      busy = true;
      try { await fn(); } catch (e) { logger.warn?.(`[telegram] фон: ${e.message}`); } finally { busy = false; }
    }, ms));
  }
  async function start() {
    if (!enabled || running) return;
    running = true;
    every(60_000, pollNews);
    every(30_000, pollNetwork);
    every(20_000, pollWatch);
    let pause = 1000;
    while (running) {
      try {
        if (!botName) {
          await init();
          await api('deleteWebhook', {}).catch(() => {});
          for (const [lc, l] of [['ru', 'ru'], ['en', 'en'], [null, 'ru']]) {
            await api('setMyCommands', { ...(lc ? { language_code: lc } : {}), commands: COMMANDS[l].map(([command, description]) => ({ command, description })) }).catch(() => {});
          }
          logger.info?.(`[telegram] бот @${botName} запущен`);
          refreshAllKeyboards().catch((e) => logger.warn?.(`[telegram] клавиатуры: ${e.message}`));
        }
        const updates = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] });
        for (const up of updates) { offset = up.update_id + 1; await handleUpdate(up); }
        pause = 1000;
      } catch (e) {
        logger.warn?.(`[telegram] ${e.message}`);
        await sleep(pause);
        pause = Math.min(pause * 2, 60_000);
      }
    }
  }
  function stop() { running = false; for (const t of timers.splice(0)) clearInterval(t); }

  return {
    get enabled() { return enabled; },
    get botName() { return botName; },
    init, start, stop, handleUpdate,
    createLinkToken, unlink, setNotify, startLogin, checkLogin, notify, notifyLogin, notifySecurity,
    forwardNotification, onAudit, pollNews, pollWatch, pollNetwork, broadcast, refreshAllKeyboards,
  };
}
