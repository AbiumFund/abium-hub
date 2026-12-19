// Telegram-бот Abium Hub (DEV-31).
// Умеет: привязать аккаунт, показать баланс ABM и статус сети, подтвердить вход на сайт,
// присылать уведомления о входах и событиях безопасности. Русский и английский.
//
// Работает через long polling (getUpdates): серверу не нужен входящий вебхук.
// Токен берётся из TELEGRAM_BOT_TOKEN; без токена бот выключен, сайт работает как раньше.
// Одноразовые ссылки привязки и входа хранятся только в виде SHA-256 и живут 10 и 5 минут.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { now } from '../db/index.js';
import { formatAbm } from '../lib/util.js';
import { translate } from '../lib/i18n.js';
import { ipGeo } from '../lib/view.js';

const LINK_TTL = 10 * 60_000;
const LOGIN_TTL = 5 * 60_000;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const newToken = () => crypto.randomBytes(24).toString('base64url'); // 32 символа: влезает в /start (до 64)
const escHtml = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const stripTags = (s) => String(s).replace(/<[^>]+>/g, '');

const T = {
  ru: {
    welcome: (site) => `Это бот <b>Abium Hub</b>.\n\nЧтобы видеть баланс ABM и получать уведомления о входах, привяжите аккаунт: на сайте откройте <b>Кабинет → Безопасность → Telegram</b> и нажмите «Привязать».\n\n${site}`,
    help: '<b>Что умеет бот</b>\n\n<b>Баланс</b> — ABM на форуме и привязанный кошелёк\n<b>Сеть</b> — статус сети Abium\n<b>Уведомления</b> — входы в аккаунт и события безопасности\n<b>Язык</b> — русский или English\n\nВход на сайт: на странице входа нажмите «Войти через Telegram» и подтвердите здесь.\n/unlink — отвязать аккаунт',
    linked: (u) => `Аккаунт <b>@${escHtml(u)}</b> привязан.\n\nТеперь здесь будут уведомления о входах, и можно входить на сайт через Telegram.`,
    linkBad: 'Ссылка для привязки устарела или уже использована. Получите новую на сайте: Кабинет → Безопасность → Telegram.',
    linkBusy: 'Этот Telegram уже привязан к другому аккаунту Abium Hub. Сначала отвяжите его там (/unlink).',
    notLinked: 'Аккаунт не привязан. На сайте откройте Кабинет → Безопасность → Telegram и нажмите «Привязать».',
    balance: (u, bal, wallet) => `<b>Баланс @${escHtml(u)}</b>\n\nНа форуме: <b>${bal} ABM</b>${wallet ? `\nКошелёк: <code>${wallet}</code>` : '\nКошелёк не привязан'}`,
    netOff: 'Сеть Abium сейчас не подключена к сайту.',
    netErr: 'Не удалось получить статус сети. Попробуйте позже.',
    net: (s) => `<b>Сеть Abium</b> — работает\n\nБлок: <b>${s.height.toLocaleString('ru-RU')}</b>\nВремя блока: ${s.avgBlockTime ? `${s.avgBlockTime.toFixed(1)} с` : '—'}\nТранзакций за сутки: ${s.txs24h}\nВ очереди: ${s.pending}\nКонсенсус: ${s.consensus}, chain id ${s.chainId}`,
    netStale: (s, ago) => `<b>Сеть Abium</b> — новых блоков нет ${ago} с\n\nПоследний блок: ${s.height.toLocaleString('ru-RU')}`,
    lang: 'Выберите язык / Choose language:',
    langSet: 'Язык: русский',
    notifyOn: 'Уведомления включены: о каждом входе в аккаунт и важных изменениях безопасности.',
    notifyOff: 'Уведомления выключены. Включить снова — кнопкой «Уведомления».',
    unlinkAsk: 'Отвязать Telegram от аккаунта? Уведомления и вход через Telegram перестанут работать.',
    unlinkYes: 'Да, отвязать', unlinkNo: 'Отмена',
    unlinked: 'Telegram отвязан от аккаунта.',
    cancelled: 'Отменено.',
    loginAsk: (u, ip, ua) => `<b>Вход на сайт Abium Hub</b>\n\nАккаунт: <b>@${escHtml(u)}</b>\nIP: ${ip}\nБраузер: ${escHtml(ua)}\n\nЭто вы входите?`,
    loginYes: 'Да, это я', loginNo: 'Нет',
    loginOk: 'Вход подтверждён. Вернитесь на сайт.',
    loginDenied: 'Вход отклонён. Если это были не вы — смените пароль на сайте.',
    loginBad: 'Запрос на вход устарел или уже обработан. Начните вход на сайте заново.',
    loginNoAcc: 'Этот Telegram не привязан к аккаунту, поэтому войти через него нельзя. Войдите на сайте по паролю и привяжите Telegram в разделе «Безопасность».',
    loginNotice: (u, ip, ua) => `<b>Вход в аккаунт @${escHtml(u)}</b>\n\nIP: ${ip}\nБраузер: ${escHtml(ua)}\n\nЕсли это были не вы — сразу смените пароль и завершите чужие сеансы в разделе «Безопасность».`,
    security: (text) => `<b>Безопасность аккаунта</b>\n\n${escHtml(text)}`,
    unknown: 'Не понял команду. Выберите действие на клавиатуре ниже или отправьте /help.',
    kb: { balance: 'Баланс', net: 'Сеть', notify: 'Уведомления', lang: 'Язык', help: 'Помощь' },
  },
  en: {
    welcome: (site) => `This is the <b>Abium Hub</b> bot.\n\nTo see your ABM balance and get login alerts, link your account: on the site open <b>Account → Security → Telegram</b> and press “Link”.\n\n${site}`,
    help: '<b>What the bot can do</b>\n\n<b>Balance</b> — ABM on the forum and your linked wallet\n<b>Network</b> — Abium network status\n<b>Notifications</b> — logins and security events\n<b>Language</b> — English or русский\n\nSign in to the site: press “Sign in with Telegram” on the login page and confirm here.\n/unlink — unlink the account',
    linked: (u) => `Account <b>@${escHtml(u)}</b> linked.\n\nYou will get login alerts here, and you can sign in to the site with Telegram.`,
    linkBad: 'The link has expired or was already used. Get a new one on the site: Account → Security → Telegram.',
    linkBusy: 'This Telegram is already linked to another Abium Hub account. Unlink it there first (/unlink).',
    notLinked: 'No account linked. On the site open Account → Security → Telegram and press “Link”.',
    balance: (u, bal, wallet) => `<b>@${escHtml(u)} balance</b>\n\nOn the forum: <b>${bal} ABM</b>${wallet ? `\nWallet: <code>${wallet}</code>` : '\nNo wallet linked'}`,
    netOff: 'The Abium network is not connected to the site right now.',
    netErr: 'Could not get the network status. Try again later.',
    net: (s) => `<b>Abium network</b> — online\n\nBlock: <b>${s.height.toLocaleString('en-US')}</b>\nBlock time: ${s.avgBlockTime ? `${s.avgBlockTime.toFixed(1)} s` : '—'}\nTransactions (24h): ${s.txs24h}\nPending: ${s.pending}\nConsensus: ${s.consensus}, chain id ${s.chainId}`,
    netStale: (s, ago) => `<b>Abium network</b> — no new blocks for ${ago} s\n\nLast block: ${s.height.toLocaleString('en-US')}`,
    lang: 'Выберите язык / Choose language:',
    langSet: 'Language: English',
    notifyOn: 'Notifications on: every login to your account and important security changes.',
    notifyOff: 'Notifications off. Turn them back on with “Notifications”.',
    unlinkAsk: 'Unlink Telegram from your account? Notifications and Telegram sign-in will stop working.',
    unlinkYes: 'Yes, unlink', unlinkNo: 'Cancel',
    unlinked: 'Telegram unlinked from your account.',
    cancelled: 'Cancelled.',
    loginAsk: (u, ip, ua) => `<b>Sign in to Abium Hub</b>\n\nAccount: <b>@${escHtml(u)}</b>\nIP: ${ip}\nBrowser: ${escHtml(ua)}\n\nIs this you?`,
    loginYes: 'Yes, it’s me', loginNo: 'No',
    loginOk: 'Sign-in confirmed. Go back to the site.',
    loginDenied: 'Sign-in denied. If it wasn’t you, change your password on the site.',
    loginBad: 'This sign-in request has expired or was already handled. Start again on the site.',
    loginNoAcc: 'This Telegram is not linked to an account, so you can’t sign in with it. Sign in with your password and link Telegram under “Security”.',
    loginNotice: (u, ip, ua) => `<b>Login to @${escHtml(u)}</b>\n\nIP: ${ip}\nBrowser: ${escHtml(ua)}\n\nIf it wasn’t you, change your password right away and end other sessions under “Security”.`,
    security: (text) => `<b>Account security</b>\n\n${escHtml(text)}`,
    unknown: 'I didn’t get that. Pick an action on the keyboard below or send /help.',
    kb: { balance: 'Balance', net: 'Network', notify: 'Notifications', lang: 'Language', help: 'Help' },
  },
};
// Картинка к каждому сообщению. Баннеры с русским текстом — только для русского языка.
const IMG_DIR = new URL('../../assets/telegram/', import.meta.url);
const IMG = {
  welcome: { ru: 'welcome', en: 'hippo' }, help: 'chat', unknown: 'chat', lang: 'chat',
  linked: 'linked', balance: 'coin', net: { ru: 'network', en: 'sphere' }, netBad: 'sphere',
  notify: 'face', notLinked: 'mark', error: 'mark', unlink: 'mark',
  login: 'markAccent', loginNotice: 'markAccent', security: 'mark',
};
const imgFor = (key, l) => { const v = IMG[key] ?? 'chat'; return typeof v === 'string' ? v : v[l] ?? v.ru; };
// Старые подписи кнопок (с эмодзи) остаются рабочими у тех, у кого клавиатура ещё старая.
const LEGACY = { '💰 Баланс': 'balance', '🌐 Сеть': 'net', '🔔 Уведомления': 'notify', '🌍 Язык': 'lang', '❓ Помощь': 'help',
  '💰 Balance': 'balance', '🌐 Network': 'net', '🔔 Notifications': 'notify', '🌍 Language': 'lang', '❓ Help': 'help' };
const ACTIONS = {}; // подпись кнопки → { действие, язык кнопки }
for (const [lang, t] of Object.entries(T)) for (const [k, v] of Object.entries(t.kb)) ACTIONS[v] = { cmd: k, lang };
for (const [v, k] of Object.entries(LEGACY)) ACTIONS[v] = { cmd: k, lang: /[а-я]/i.test(v) ? 'ru' : 'en' };

/** Короткое описание браузера из User-Agent: «Chrome, Windows». */
export function shortUa(ua = '', lang = 'ru') {
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /YaBrowser/.test(ua) ? (lang === 'en' ? 'Yandex Browser' : 'Яндекс Браузер') : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : (lang === 'en' ? 'browser' : 'браузер');
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${b}, ${os}` : b;
}

export function createTelegram({ db, config, chain, audit, logger = console, api: injectedApi = null }) {
  const token = config.telegram?.token || '';
  const enabled = Boolean(token || injectedApi);
  let botName = '';
  let running = false;
  let offset = 0;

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
      method: 'POST', headers, body,
      signal: AbortSignal.timeout(method === 'getUpdates' ? 40_000 : 30_000),
    });
    const data = await r.json().catch(() => ({}));
    if (!data.ok) throw new Error(`Telegram ${method}: ${data.description || r.status}`);
    return data.result;
  }

  const userByChat = (chatId) => db.get('SELECT * FROM users WHERE telegram_id = ?', String(chatId));
  // Язык: у привязанного аккаунта — users.telegram_lang, иначе выбранный в этом чате, иначе язык Telegram.
  const chatLang = (chatId) => db.get('SELECT lang FROM tg_chats WHERE chat_id = ?', String(chatId))?.lang;
  const saveChatLang = (chatId, l) => db.run('INSERT INTO tg_chats(chat_id, lang) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET lang = excluded.lang', String(chatId), l);
  const langOf = (u, from, chatId) => {
    if (u?.telegram_lang === 'en' || u?.telegram_lang === 'ru') return u.telegram_lang;
    const c = chatId != null ? chatLang(chatId) : null;
    if (c === 'en' || c === 'ru') return c;
    return from?.language_code && !/^(ru|uk|be|kk)/.test(from.language_code) ? 'en' : 'ru';
  };
  const setLang = (chatId, u, l) => {
    saveChatLang(chatId, l);
    if (u) db.run('UPDATE users SET telegram_lang = ? WHERE id = ?', l, u.id);
  };
  const keyboard = (l) => ({ keyboard: [[{ text: T[l].kb.balance }, { text: T[l].kb.net }], [{ text: T[l].kb.notify }, { text: T[l].kb.lang }, { text: T[l].kb.help }]], resize_keyboard: true, is_persistent: true });
  // Каждое сообщение — картинка с подписью. file_id запоминаем, чтобы не загружать файл повторно.
  const fileIds = new Map();
  async function send(chatId, text, extra = {}, img = 'chat') {
    const name = img;
    const cached = fileIds.get(name);
    const params = { chat_id: chatId, photo: cached || new URL(`${name}.jpg`, IMG_DIR), caption: text, parse_mode: 'HTML', ...extra };
    try {
      const res = await api('sendPhoto', params);
      const id = res?.photo?.at?.(-1)?.file_id;
      if (id && !cached) fileIds.set(name, id);
      return res;
    } catch (e) {
      if (cached) fileIds.delete(name);
      // запасной вариант: если картинка не ушла, сообщение всё равно доставляется текстом
      logger.warn?.(`[telegram] фото ${name}: ${e.message}`);
      return api('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
    }
  }
  const sendK = (chatId, l, key, text, extra = {}) => send(chatId, text, { reply_markup: keyboard(l), ...extra }, imgFor(key, l));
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
    db.run("DELETE FROM tg_logins WHERE expires_at < ?", now() - 60 * 60_000);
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

  // ---------- Уведомления ----------
  function notify(userId, text, img = 'chat') {
    if (!enabled) return;
    const u = db.get('SELECT telegram_id, telegram_notify FROM users WHERE id = ?', userId);
    if (!u?.telegram_id || !u.telegram_notify) return;
    send(u.telegram_id, text, {}, img).catch((e) => logger.warn?.(`[telegram] уведомление: ${e.message}`));
  }
  function notifyLogin(user, { ip, ua }) {
    const u = db.get('SELECT username, telegram_lang FROM users WHERE id = ?', user.id);
    if (!u) return;
    const l = u.telegram_lang === 'en' ? 'en' : 'ru';
    notify(user.id, T[l].loginNotice(u.username, ipLine(ip, l), shortUa(ua, l)), imgFor('loginNotice', l));
  }
  function notifySecurity(user, text) {
    const u = db.get('SELECT telegram_lang FROM users WHERE id = ?', user.id);
    const l = u?.telegram_lang === 'en' ? 'en' : 'ru';
    notify(user.id, T[l].security(l === 'en' ? translate(text) : text), imgFor('security', l));
  }

  // ---------- Ответы бота ----------
  async function netStatus(l) {
    if (!chain?.native) return { text: T[l].netOff, img: 'netBad' };
    try {
      const s = await chain.rpc('abium_status');
      const ago = Math.round(Date.now() / 1000 - s.headTimestamp);
      return ago > 60 ? { text: T[l].netStale(s, ago), img: 'netBad' } : { text: T[l].net(s), img: 'net' };
    } catch { return { text: T[l].netErr, img: 'netBad' }; }
  }
  function balanceText(u, l) {
    return T[l].balance(u.username, formatAbm(u.balance, { digits: 4 }), u.wallet_address || '');
  }
  const langButtons = { inline_keyboard: [[{ text: 'Русский', callback_data: 'lang:ru' }, { text: 'English', callback_data: 'lang:en' }]] };

  async function onStart(msg, payload) {
    const chatId = msg.chat.id;
    const from = msg.from || {};
    let u = userByChat(chatId);
    const l = langOf(u, from, chatId);
    if (payload.startsWith('link_')) {
      const row = db.get('SELECT * FROM tg_link_tokens WHERE token_hash = ? AND expires_at > ?', sha(payload.slice(5)), now());
      if (!row) return sendK(chatId, l, 'error', T[l].linkBad);
      if (u && u.id !== row.user_id) return sendK(chatId, l, 'error', T[l].linkBusy);
      db.run('DELETE FROM tg_link_tokens WHERE token_hash = ?', row.token_hash);
      // один аккаунт — один Telegram: старый чат этого аккаунта отвязывается
      db.run('UPDATE users SET telegram_id = ?, telegram_username = ?, telegram_lang = ?, telegram_notify = 1 WHERE id = ?',
        String(chatId), from.username ? String(from.username).slice(0, 64) : null, l, row.user_id);
      audit.log('telegram.linked', { actorId: row.user_id, targetType: 'user', targetId: row.user_id, meta: { tg: from.username || null } });
      u = userByChat(chatId);
      return sendK(chatId, l, 'linked', T[l].linked(u.username));
    }
    if (payload.startsWith('login_')) {
      const r = db.get("SELECT * FROM tg_logins WHERE token_hash = ? AND status = 'pending' AND expires_at > ?", sha(payload.slice(6)), now());
      if (!r) return sendK(chatId, l, 'error', T[l].loginBad);
      if (!u) return sendK(chatId, l, 'notLinked', T[l].loginNoAcc);
      return send(chatId, T[l].loginAsk(u.username, ipLine(r.ip, l), shortUa(r.ua, l)), {
        reply_markup: { inline_keyboard: [[{ text: T[l].loginYes, callback_data: `login:ok:${r.id}` }, { text: T[l].loginNo, callback_data: `login:no:${r.id}` }]] },
      }, imgFor('login', l));
    }
    return u ? sendK(chatId, l, 'help', T[l].help) : sendK(chatId, l, 'welcome', T[l].welcome(config.siteUrl));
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
    if (button && button.lang !== l) { l = button.lang; setLang(chatId, u, l); }
    const cmd = button?.cmd || (text.match(/^\/(\w+)/)?.[1] ?? '').toLowerCase();
    if (cmd === 'help') return sendK(chatId, l, 'help', T[l].help);
    if (cmd === 'lang' || cmd === 'language') return send(chatId, T[l].lang, { reply_markup: langButtons }, imgFor('lang', l));
    if (cmd === 'net' || cmd === 'status' || cmd === 'network') { const r = await netStatus(l); return sendK(chatId, l, r.img, r.text); }
    if (!u) return sendK(chatId, l, 'notLinked', T[l].notLinked);
    if (cmd === 'balance') return sendK(chatId, l, 'balance', balanceText(u, l));
    if (cmd === 'notify' || cmd === 'notifications') {
      setNotify(u.id, !u.telegram_notify);
      return sendK(chatId, l, 'notify', u.telegram_notify ? T[l].notifyOff : T[l].notifyOn);
    }
    if (cmd === 'unlink') {
      return send(chatId, T[l].unlinkAsk, { reply_markup: { inline_keyboard: [[{ text: T[l].unlinkYes, callback_data: 'unlink:yes' }, { text: T[l].unlinkNo, callback_data: 'unlink:no' }]] } }, imgFor('unlink', l));
    }
    return sendK(chatId, l, 'unknown', T[l].unknown);
  }

  async function onCallback(q) {
    const chatId = q.message?.chat?.id;
    const data = String(q.data || '');
    const answer = (text) => api('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text } : {}) }).catch(() => {});
    // сообщения бота — картинки, поэтому меняем подпись; у старых текстовых сообщений — текст
    const edit = (text) => api(q.message?.photo ? 'editMessageCaption' : 'editMessageText', {
      chat_id: chatId, message_id: q.message.message_id, ...(q.message?.photo ? { caption: text } : { text }), parse_mode: 'HTML',
    }).catch(() => {});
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
      return u ? sendK(chatId, l, 'help', T[l].help) : sendK(chatId, l, 'welcome', T[l].welcome(config.siteUrl));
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
  async function init() {
    if (!enabled) return false;
    const me = await api('getMe');
    botName = me.username;
    return true;
  }
  async function start() {
    if (!enabled || running) return;
    running = true;
    let pause = 1000;
    while (running) {
      try {
        if (!botName) {
          await init();
          await api('deleteWebhook', {}).catch(() => {});
          for (const [lc, l] of [['ru', 'ru'], ['en', 'en'], [null, 'ru']]) {
            await api('setMyCommands', { ...(lc ? { language_code: lc } : {}), commands: l === 'en'
              ? [{ command: 'balance', description: 'ABM balance' }, { command: 'status', description: 'Network status' }, { command: 'notify', description: 'Notifications on/off' }, { command: 'lang', description: 'Language' }, { command: 'help', description: 'Help' }]
              : [{ command: 'balance', description: 'Баланс ABM' }, { command: 'status', description: 'Статус сети' }, { command: 'notify', description: 'Уведомления вкл/выкл' }, { command: 'lang', description: 'Язык' }, { command: 'help', description: 'Помощь' }] }).catch(() => {});
          }
          logger.info?.(`[telegram] бот @${botName} запущен`);
        }
        const updates = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] });
        for (const up of updates) { offset = up.update_id + 1; await handleUpdate(up); }
        pause = 1000;
      } catch (e) {
        logger.warn?.(`[telegram] ${e.message}`);
        await new Promise((r) => setTimeout(r, pause));
        pause = Math.min(pause * 2, 60_000);
      }
    }
  }
  function stop() { running = false; }

  return {
    get enabled() { return enabled; },
    get botName() { return botName; },
    init, start, stop, handleUpdate,
    createLinkToken, unlink, setNotify, startLogin, checkLogin, notify, notifyLogin, notifySecurity,
  };
}
