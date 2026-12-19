// Покупка ABM за криптовалюту (BTC, ETH, SOL, USDT и USDC в сети Ethereum).
//
// Цену 1 ABM в долларах и запас ABM к продаже задаёт администратор. Покупатель создаёт заказ:
// сервер фиксирует курс монеты, считает точную сумму к оплате и добавляет к ней уникальный «хвост»,
// чтобы среди открытых заказов этой монеты не было двух одинаковых сумм. После оплаты покупатель
// вводит хеш транзакции, сервер сам проверяет её в блокчейне: получатель — наш адрес, сумма — ровно
// сумма заказа, транзакция успешна и отправлена после создания заказа, хеш ещё не использован.
// Когда набралось нужное число подтверждений, ABM зачисляются на баланс (idem_key — один раз).
// Крупные заказы и всё спорное (оплата после срока счёта) уходят на ручную проверку администратору.
import crypto from 'node:crypto';
import { now } from '../db/index.js';
import { HttpError, UNIT, formatAbm, isEn } from '../lib/util.js';

const MIN = 60_000;
const DAY = 86_400_000;
const MICRO = 1_000_000n;

export const ASSETS = {
  BTC: { network: 'btc', decimals: 8, shown: 8, tagMax: 999, minConf: 2, title: 'Bitcoin', net: 'Bitcoin', gecko: 'bitcoin' },
  ETH: { network: 'eth', decimals: 18, shown: 8, tagMax: 9999, minConf: 12, title: 'Ether', net: 'Ethereum', gecko: 'ethereum' },
  SOL: { network: 'sol', decimals: 9, shown: 9, tagMax: 99999, minConf: 1, title: 'Solana', net: 'Solana', gecko: 'solana' },
  USDT: { network: 'eth', decimals: 6, shown: 6, tagMax: 9999, minConf: 12, title: 'Tether USD', net: 'Ethereum (ERC-20)', gecko: 'tether', stable: true,
    token: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
  USDC: { network: 'eth', decimals: 6, shown: 6, tagMax: 9999, minConf: 12, title: 'USD Coin', net: 'Ethereum (ERC-20)', gecko: 'usd-coin', stable: true,
    token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
};
export const ASSET_KEYS = Object.keys(ASSETS);

export const ORDER_STATUS = {
  awaiting: 'Ожидает оплаты', confirming: 'Ждём подтверждений сети', review: 'На проверке у администратора',
  paid: 'Оплачен — ABM зачислены', expired: 'Счёт истёк', rejected: 'Отклонён',
};

const ADDRESS_RE = {
  btc: /^(bc1[02-9ac-hj-np-z]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/,
  eth: /^0x[0-9a-fA-F]{40}$/,
  sol: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
};
const TXID_RE = {
  btc: /^[0-9a-fA-F]{64}$/,
  eth: /^0x[0-9a-fA-F]{64}$/,
  sol: /^[1-9A-HJ-NP-Za-km-z]{64,90}$/,
};
export const validAddress = (asset, a) => ADDRESS_RE[ASSETS[asset].network].test(String(a ?? '').trim());
export const normTxid = (network, t) => {
  let s = String(t ?? '').trim();
  // Часто вставляют ссылку из обозревателя — берём последний сегмент пути
  if (/^https?:\/\//i.test(s)) s = s.replace(/[?#].*$/, '').split('/').filter(Boolean).pop() ?? '';
  if (network === 'eth' && /^[0-9a-fA-F]{64}$/.test(s)) s = `0x${s}`;
  if (network !== 'sol') s = s.toLowerCase();
  return TXID_RE[network].test(s) ? s : null;
};

/** «0,0125» → 12500 микродолларов. null, если формат неверный. */
export function parseUsd(input) {
  // «1,000.50» (английский формат) и «1 000,50» (русский)
  let s = String(input ?? '').trim().replace(/\s/g, '');
  s = s.includes('.') ? s.replace(/,/g, '') : s.replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  return Number(BigInt(w) * MICRO + BigInt(f.padEnd(6, '0')));
}
export function formatUsd(micro, digits = 2) {
  const n = BigInt(micro ?? 0);
  const en = isEn();
  const whole = (n / MICRO).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  let frac = (n % MICRO).toString().padStart(6, '0');
  frac = frac.slice(0, Math.max(digits, frac.replace(/0+$/, '').length)).slice(0, 6);
  if (frac.length > digits) frac = frac.replace(/0+$/, '').padEnd(digits, '0');
  return frac ? `${whole}${en ? '.' : ','}${frac}` : whole;
}
/** Сумма в минимальных единицах монеты → «0.00123456» (точка: так её понимают кошельки). */
export function formatCoin(asset, units) {
  const { decimals } = ASSETS[asset];
  const n = BigInt(units);
  const base = 10n ** BigInt(decimals);
  const frac = (n % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${n / base}.${frac}` : `${n / base}`;
}
const ceilDiv = (a, b) => (a + b - 1n) / b;

/** Ссылка для QR-кода: кошелёк сам подставит адрес и сумму. */
export function paymentUri(order) {
  const a = ASSETS[order.asset];
  const amt = formatCoin(order.asset, order.amount);
  if (order.asset === 'BTC') return `bitcoin:${order.address}?amount=${amt}`;
  if (order.asset === 'SOL') return `solana:${order.address}?amount=${amt}`;
  if (order.asset === 'ETH') return `ethereum:${order.address}@1?value=${order.amount}`;
  return `ethereum:${a.token}@1/transfer?address=${order.address}&uint256=${order.amount}`;
}

// ---------- Проверка транзакций в сетях (публичные API, без ключей) ----------
async function getJson(url, init = {}, timeout = 12_000) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout), headers: { accept: 'application/json', 'user-agent': 'abium-hub', ...(init.headers ?? {}) } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} ${new URL(url).host}`);
  return res.json();
}
async function rpc(url, method, params) {
  const j = await getJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (j?.error) throw new Error(`${method}: ${j.error.message ?? 'RPC error'}`);
  return j?.result ?? null;
}
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/**
 * Каждая проверка возвращает { found, paid (сумма в мин. единицах на наш адрес, строкой), success, time (мс или null), confirmations, final }.
 * paid считает только поступления на адрес заказа в нужной монете.
 */
export function createChainAdapters(cfg = {}) {
  const ethRpc = cfg.ethRpc || 'https://ethereum-rpc.publicnode.com';
  const solRpc = cfg.solRpc || 'https://api.mainnet-beta.solana.com';
  const btcApi = (cfg.btcApi || 'https://mempool.space/api').replace(/\/$/, '');
  // Обозреватель Ethereum с открытым API (без ключа): история входящих переводов адреса.
  const ethScan = (cfg.ethScanApi || 'https://eth.blockscout.com/api/v2').replace(/\/$/, '');
  return {
    /**
     * Последние входящие платежи на адрес приёма: [{ txid, paid, time }]. Нужны для автопоиска оплаты
     * по уникальной сумме счёта — покупателю не обязательно вводить хеш, система находит перевод сама.
     */
    async incoming({ network, address, token }) {
      if (network === 'btc') {
        const txs = (await getJson(`${btcApi}/address/${address}/txs`)) ?? [];
        return txs.map((tx) => {
          let paid = 0n;
          for (const o of tx.vout ?? []) if (o.scriptpubkey_address === address) paid += BigInt(o.value);
          return { txid: tx.txid, paid: paid.toString(), time: tx.status?.block_time ? tx.status.block_time * 1000 : Date.now() };
        }).filter((x) => x.paid !== '0');
      }
      if (network === 'eth') {
        if (token) {
          const j = await getJson(`${ethScan}/addresses/${address}/token-transfers?type=ERC-20&filter=to&token=${token}`);
          return (j?.items ?? []).filter((i) => String(i.to?.hash ?? '').toLowerCase() === address.toLowerCase())
            .map((i) => ({ txid: i.transaction_hash, paid: String(i.total?.value ?? '0'), time: Date.parse(i.timestamp) || Date.now() }));
        }
        const j = await getJson(`${ethScan}/addresses/${address}/transactions?filter=to`);
        return (j?.items ?? []).filter((i) => String(i.to?.hash ?? '').toLowerCase() === address.toLowerCase() && i.status !== 'error')
          .map((i) => ({ txid: i.hash, paid: String(i.value ?? '0'), time: Date.parse(i.timestamp) || Date.now() }));
      }
      if (network === 'sol') {
        const sigs = (await rpc(solRpc, 'getSignaturesForAddress', [address, { limit: 15, commitment: 'confirmed' }])) ?? [];
        const out = [];
        for (const sg of sigs.filter((x) => !x.err).slice(0, 15)) {
          const tx = await rpc(solRpc, 'getTransaction', [sg.signature, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]).catch(() => null);
          if (!tx) continue;
          const keys = (tx.transaction?.message?.accountKeys ?? []).map((k) => (typeof k === 'string' ? k : k.pubkey));
          const i = keys.indexOf(address);
          const paid = i >= 0 ? BigInt(tx.meta.postBalances[i]) - BigInt(tx.meta.preBalances[i]) : 0n;
          if (paid > 0n) out.push({ txid: sg.signature, paid: paid.toString(), time: (sg.blockTime ?? tx.blockTime ?? Date.now() / 1000) * 1000 });
        }
        return out;
      }
      return [];
    },
    async btc({ txid, address }) {
      const tx = await getJson(`${btcApi}/tx/${txid}`);
      if (!tx) return { found: false };
      let paid = 0n;
      for (const o of tx.vout ?? []) if (o.scriptpubkey_address === address) paid += BigInt(o.value);
      let confirmations = 0;
      if (tx.status?.confirmed) {
        const tip = Number(await (await fetch(`${btcApi}/blocks/tip/height`, { signal: AbortSignal.timeout(12_000) })).text());
        confirmations = tip - tx.status.block_height + 1;
      }
      return { found: true, success: true, paid: paid.toString(), time: tx.status?.block_time ? tx.status.block_time * 1000 : null, confirmations, final: false };
    },
    async eth({ txid, address, token }) {
      const [tx, rc] = await Promise.all([rpc(ethRpc, 'eth_getTransactionByHash', [txid]), rpc(ethRpc, 'eth_getTransactionReceipt', [txid])]);
      if (!tx) return { found: false };
      if (!rc || !rc.blockNumber) return { found: true, success: true, paid: '0', time: null, confirmations: 0, pending: true };
      const [head, block] = await Promise.all([rpc(ethRpc, 'eth_blockNumber', []), rpc(ethRpc, 'eth_getBlockByNumber', [rc.blockNumber, false]).catch(() => null)]);
      const me = address.toLowerCase();
      let paid = 0n;
      if (!token) {
        if (String(tx.to ?? '').toLowerCase() === me) paid = BigInt(tx.value);
      } else {
        const topic = `0x${me.slice(2).padStart(64, '0')}`;
        for (const l of rc.logs ?? []) {
          if (String(l.address).toLowerCase() === token && l.topics?.[0] === TRANSFER_TOPIC && String(l.topics?.[2]).toLowerCase() === topic) paid += BigInt(l.data);
        }
      }
      return { found: true, success: rc.status === '0x1', paid: paid.toString(), time: block ? Number(BigInt(block.timestamp)) * 1000 : null, confirmations: Number(BigInt(head) - BigInt(rc.blockNumber)) + 1, final: false };
    },
    async sol({ txid, address }) {
      const opts = (commitment) => [txid, { encoding: 'jsonParsed', commitment, maxSupportedTransactionVersion: 0 }];
      let tx = await rpc(solRpc, 'getTransaction', opts('finalized'));
      let final = true;
      if (!tx) { tx = await rpc(solRpc, 'getTransaction', opts('confirmed')); final = false; }
      if (!tx) return { found: false };
      const keys = (tx.transaction?.message?.accountKeys ?? []).map((k) => (typeof k === 'string' ? k : k.pubkey));
      const i = keys.indexOf(address);
      const paid = i >= 0 ? BigInt(tx.meta.postBalances[i]) - BigInt(tx.meta.preBalances[i]) : 0n;
      return { found: true, success: tx.meta?.err == null, paid: (paid > 0n ? paid : 0n).toString(), time: tx.blockTime ? tx.blockTime * 1000 : null, confirmations: final ? 1 : 0, final };
    },
  };
}

/** Курсы монет к доллару (CoinGecko), кешируются на 2 минуты. Ручной курс из админки важнее. */
export function createRateSource(cfg = {}) {
  const url = cfg.ratesUrl || 'https://api.coingecko.com/api/v3/simple/price';
  let cache = null;
  return async function rates() {
    if (cache && Date.now() - cache.at < 2 * MIN) return cache.rates;
    const ids = [...new Set(Object.values(ASSETS).map((a) => a.gecko))].join(',');
    const j = await getJson(`${url}?ids=${ids}&vs_currencies=usd`);
    const out = {};
    for (const [k, a] of Object.entries(ASSETS)) {
      const v = j?.[a.gecko]?.usd;
      if (typeof v === 'number' && v > 0) out[k] = parseUsd(v.toFixed(6));
    }
    cache = { at: Date.now(), rates: out };
    return out;
  };
}

export function createExchange({ db, ledger, settings, notifications, audit, logger = console, adapters, rateSource }) {
  for (const [k, a] of Object.entries(ASSETS)) {
    db.run('INSERT OR IGNORE INTO exchange_assets(asset, min_conf, manual_rate) VALUES (?, ?, ?)', k, a.minConf, a.stable ? '1' : '');
  }
  const assetRows = () => Object.fromEntries(db.all('SELECT * FROM exchange_assets').map((r) => [r.asset, r]));

  async function quoteRates() {
    let live = {};
    try { live = await rateSource(); } catch (e) { logger.warn?.(`[exchange] курсы: ${e.message}`); }
    const rows = assetRows();
    const out = {};
    for (const k of ASSET_KEYS) {
      const manual = parseUsd(rows[k]?.manual_rate);
      let r = manual || live[k] || null;
      // Стейблкоин вне 0,90–1,10 $ — что-то не так с источником, такую монету не принимаем
      if (r && ASSETS[k].stable && (r < 900_000 || r > 1_100_000)) r = null;
      out[k] = r ? { rate: r, source: manual ? 'manual' : 'live' } : null;
    }
    return out;
  }

  /** То, что видит покупатель: включено ли, цена, остаток, какие монеты принимаются. */
  async function info() {
    const s = settings.all();
    const rows = assetRows();
    const reserved = db.get("SELECT COALESCE(SUM(abm), 0) s FROM exchange_orders WHERE status IN ('awaiting','confirming','review')").s;
    const rates = await quoteRates();
    const assets = ASSET_KEYS.map((k) => ({ key: k, ...ASSETS[k], enabled: !!rows[k].enabled && validAddress(k, rows[k].address) && !!rates[k], rate: rates[k]?.rate ?? null }));
    const available = Math.max(0, s.exchange_stock - reserved);
    const open = s.exchange_enabled && s.exchange_price > 0 && available > 0 && assets.some((a) => a.enabled);
    return { open, enabled: s.exchange_enabled, price: s.exchange_price, stock: s.exchange_stock, available, reserved, assets,
      min: s.exchange_min_usd, max: s.exchange_max_usd, daily: s.exchange_daily_usd, review: s.exchange_review_usd, quoteMinutes: s.exchange_quote_minutes };
  }

  function usedToday(userId, t = now()) {
    return db.get("SELECT COALESCE(SUM(usd_micro), 0) s FROM exchange_orders WHERE user_id = ? AND created_at >= ? AND status IN ('awaiting','confirming','review','paid')", userId, t - DAY).s;
  }

  async function createOrder(user, { asset, abm }) {
    if (!user) throw new HttpError(401, 'Войдите, чтобы купить ABM');
    if (user.status !== 'active') throw new HttpError(403, 'Аккаунт ограничен');
    if (!user.email_verified) throw new HttpError(403, 'Сначала подтвердите почту — так мы сможем связаться с вами по заказу');
    const inf = await info();
    if (!inf.open) throw new HttpError(400, 'Покупка ABM сейчас недоступна');
    const a = inf.assets.find((x) => x.key === asset);
    if (!a || !a.enabled) throw new HttpError(400, 'Эта монета сейчас не принимается');
    if (!Number.isSafeInteger(abm) || abm <= 0) throw new HttpError(400, 'Укажите, сколько ABM купить');
    if (abm > inf.available) throw new HttpError(400, `Сейчас к продаже доступно ${formatAbm(inf.available)} ABM`);
    const usd = Number(ceilDiv(BigInt(abm) * BigInt(inf.price), BigInt(UNIT)));
    if (usd < inf.min) throw new HttpError(400, `Минимальная покупка — ${formatUsd(inf.min)} $`);
    if (usd > inf.max) throw new HttpError(400, `Максимум за один заказ — ${formatUsd(inf.max)} $`);
    if (usedToday(user.id) + usd > inf.daily) throw new HttpError(400, `Лимит покупок — ${formatUsd(inf.daily)} $ за сутки`);
    if (db.get("SELECT COUNT(*) c FROM exchange_orders WHERE user_id = ? AND status = 'awaiting'", user.id).c >= 3) {
      throw new HttpError(400, 'У вас уже 3 неоплаченных счёта — оплатите или дождитесь, пока они истекут');
    }
    const meta = ASSETS[asset];
    const address = assetRows()[asset].address.trim();
    const step = 10n ** BigInt(meta.decimals - meta.shown);
    // Точная сумма в минимальных единицах, округлённая вверх до шага, который показываем
    let base = ceilDiv(BigInt(usd) * 10n ** BigInt(meta.decimals), BigInt(a.rate));
    base = ceilDiv(base, step) * step;
    const t = now();
    for (let attempt = 0; attempt < 20; attempt++) {
      const amount = (base + BigInt(crypto.randomInt(1, meta.tagMax + 1)) * step).toString();
      try {
        const r = db.run(`INSERT INTO exchange_orders(user_id, asset, network, address, abm, usd_micro, price_micro, rate_micro, amount, created_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, user.id, asset, meta.network, address, abm, usd, inf.price, a.rate, amount, t, t + inf.quoteMinutes * MIN);
        const id = Number(r.lastInsertRowid);
        audit.log('exchange.order_created', { actorId: user.id, targetType: 'exchange_order', targetId: id, meta: { asset, abm: formatAbm(abm), usd: formatUsd(usd), amount: formatCoin(asset, amount) } });
        return order(id);
      } catch (e) {
        if (!/UNIQUE/.test(e.message)) throw e;
      }
    }
    throw new HttpError(503, 'Не удалось выставить счёт, попробуйте ещё раз');
  }

  const order = (id) => db.get('SELECT o.*, u.username FROM exchange_orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?', id);
  const myOrders = (userId, limit = 20) => db.all('SELECT * FROM exchange_orders WHERE user_id = ? ORDER BY id DESC LIMIT ?', userId, limit);
  const list = ({ status, limit = 100 } = {}) => (status
    ? db.all('SELECT o.*, u.username FROM exchange_orders o JOIN users u ON u.id = o.user_id WHERE o.status = ? ORDER BY o.id DESC LIMIT ?', status, limit)
    : db.all('SELECT o.*, u.username FROM exchange_orders o JOIN users u ON u.id = o.user_id ORDER BY o.id DESC LIMIT ?', limit));

  function notifyAdmins(text) {
    for (const { id } of db.all("SELECT id FROM users WHERE role = 'admin' AND status = 'active'")) notifications.push(id, { kind: 'system', actorId: null, text, link: '/admin/exchange' });
  }

  /** Зачисление ABM по заказу (один раз). Запас к продаже уменьшается в той же транзакции. */
  function credit(o, { adminId = null, note = '' } = {}) {
    const done = db.tx(() => {
      const cur = db.get('SELECT status FROM exchange_orders WHERE id = ?', o.id);
      if (cur.status === 'paid') return false;
      const stock = settings.get('exchange_stock');
      if (stock < o.abm) throw new HttpError(409, 'Запас ABM к продаже меньше суммы заказа — увеличьте его в настройках покупки');
      settings.set('exchange_stock', stock - o.abm);
      ledger.apply(o.user_id, o.abm, 'exchange_buy', { ref: `exchange:${o.id}`, memo: `${formatCoin(o.asset, o.amount)} ${o.asset}`, idemKey: `exchange:${o.id}` });
      db.run("UPDATE exchange_orders SET status = 'paid', paid_at = ?, admin_id = COALESCE(?, admin_id), note = CASE WHEN ? = '' THEN note ELSE ? END WHERE id = ?", now(), adminId, note, note, o.id);
      return true;
    });
    if (!done) return false;
    notifications.push(o.user_id, { kind: 'abm', actorId: null, text: `Покупка ABM: зачислено ${formatAbm(o.abm)} ABM по заказу №${o.id}`, link: `/buy/order/${o.id}` });
    audit.log('exchange.order_paid', { actorId: adminId, targetType: 'exchange_order', targetId: o.id, meta: { abm: formatAbm(o.abm), asset: o.asset, amount: formatCoin(o.asset, o.amount), txid: o.txid } });
    return true;
  }

  function toReview(o, note) {
    db.run("UPDATE exchange_orders SET status = 'review', note = ? WHERE id = ? AND status IN ('awaiting','confirming','expired')", note, o.id);
    notifyAdmins(`Покупка ABM: заказ №${o.id} (@${o.username ?? o.user_id}, ${formatAbm(o.abm)} ABM) ждёт проверки — ${note}`);
  }

  /** Проверяет транзакцию заказа в сети и двигает статус. Возвращает обновлённый заказ. */
  async function check(o) {
    const meta = ASSETS[o.asset];
    const res = await adapters[o.network]({ txid: o.txid, address: o.address, token: meta.token ?? null });
    db.run('UPDATE exchange_orders SET checked_at = ? WHERE id = ?', now(), o.id);
    if (!res.found) return { order: order(o.id), res };
    const settled = o.network === 'sol' ? res.final : !res.pending && res.confirmations >= (assetRows()[o.asset].min_conf || meta.minConf);
    if (!settled) return { order: order(o.id), res };
    if (!res.success || res.paid !== o.amount) { toReview(o, `в сети: ${res.success ? `пришло ${formatCoin(o.asset, res.paid)}` : 'транзакция не прошла'}`); return { order: order(o.id), res }; }
    if (res.time != null && res.time < o.created_at - 5 * MIN) { toReview(o, 'транзакция отправлена раньше, чем выставлен счёт'); return { order: order(o.id), res }; }
    if (res.time != null && res.time > o.expires_at) { toReview(o, 'оплата пришла после срока счёта'); return { order: order(o.id), res }; }
    if (o.status === 'expired') { toReview(o, 'оплата найдена после истечения счёта'); return { order: order(o.id), res }; }
    if (o.usd_micro >= settings.get('exchange_review_usd')) { toReview(o, 'крупный заказ — ручное подтверждение'); return { order: order(o.id), res }; }
    credit(o);
    return { order: order(o.id), res };
  }

  /** Покупатель указывает хеш оплаты. Неверный хеш к заказу не привязывается. */
  async function submitTx(user, id, rawTx) {
    const o = order(id);
    if (!o || o.user_id !== user.id) throw new HttpError(404, 'Заказ не найден');
    if (!['awaiting', 'expired'].includes(o.status)) throw new HttpError(400, 'По этому заказу хеш уже указан');
    if (o.status === 'expired' && now() - o.expires_at > 7 * DAY) throw new HttpError(400, 'Счёт истёк больше недели назад — напишите в поддержку');
    const txid = normTxid(o.network, rawTx);
    if (!txid) throw new HttpError(400, 'Неверный формат хеша транзакции');
    if (db.get('SELECT 1 FROM exchange_orders WHERE network = ? AND txid = ?', o.network, txid)) throw new HttpError(409, 'Эта транзакция уже засчитана по другому заказу');
    let res;
    try {
      res = await adapters[o.network]({ txid, address: o.address, token: ASSETS[o.asset].token ?? null });
    } catch (e) {
      logger.warn?.(`[exchange] проверка ${o.network} ${txid}: ${e.message}`);
      throw new HttpError(503, 'Сеть сейчас не отвечает — попробуйте через пару минут');
    }
    if (!res.found) throw new HttpError(404, 'Транзакция не найдена в сети. Проверьте хеш или подождите минуту, пока она разойдётся по сети');
    if (!res.pending && !res.success) throw new HttpError(400, 'Эта транзакция завершилась ошибкой в сети');
    if (!res.pending && res.paid !== o.amount) {
      throw new HttpError(400, res.paid === '0'
        ? 'В этой транзакции нет перевода на адрес заказа в нужной монете'
        : `Сумма не совпадает: пришло ${formatCoin(o.asset, res.paid)} ${o.asset}, по счёту ${formatCoin(o.asset, o.amount)} ${o.asset}. Напишите в поддержку`);
    }
    if (res.time != null && res.time < o.created_at - 5 * MIN) throw new HttpError(400, 'Транзакция отправлена раньше, чем выставлен этот счёт');
    const status = o.status === 'expired' ? 'expired' : 'confirming';
    try {
      db.run("UPDATE exchange_orders SET txid = ?, status = ? WHERE id = ? AND status IN ('awaiting','expired')", txid, status, o.id);
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'Эта транзакция уже засчитана по другому заказу');
      throw e;
    }
    audit.log('exchange.tx_submitted', { actorId: user.id, targetType: 'exchange_order', targetId: o.id, meta: { txid } });
    return (await check(order(o.id))).order;
  }

  /**
   * Автопоиск оплаты: для неоплаченных счетов смотрим последние входящие переводы на адрес приёма
   * и ищем перевод ровно на сумму счёта (суммы уникальны среди открытых счетов монеты).
   * Найденная транзакция привязывается к заказу так же, как если бы покупатель ввёл её хеш сам.
   */
  async function autodetect(t = now()) {
    if (!adapters.incoming) return 0;
    const open = db.all(`SELECT o.*, u.username FROM exchange_orders o JOIN users u ON u.id = o.user_id
      WHERE o.txid IS NULL AND (o.status = 'awaiting' OR (o.status = 'expired' AND o.expires_at > ?)) ORDER BY o.id LIMIT 100`, t - DAY);
    const groups = new Map();
    for (const o of open) {
      const key = `${o.asset}|${o.address}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    }
    let found = 0;
    for (const orders of groups.values()) {
      const { asset, network, address } = orders[0];
      let txs;
      try { txs = await adapters.incoming({ network, address, token: ASSETS[asset].token ?? null }); } catch (e) { logger.warn?.(`[exchange] автопоиск ${asset}: ${e.message}`); continue; }
      for (const o of orders) {
        const hit = txs.find((x) => x.paid === o.amount && x.time >= o.created_at - 5 * MIN
          && !db.get('SELECT 1 FROM exchange_orders WHERE network = ? AND txid = ?', network, x.txid));
        if (!hit) continue;
        try {
          db.run("UPDATE exchange_orders SET txid = ?, status = CASE WHEN status = 'expired' THEN 'expired' ELSE 'confirming' END WHERE id = ? AND txid IS NULL", hit.txid, o.id);
        } catch (e) { if (/UNIQUE/.test(e.message)) continue; throw e; }
        audit.log('exchange.tx_detected', { actorId: null, targetType: 'exchange_order', targetId: o.id, meta: { txid: hit.txid } });
        notifications.push(o.user_id, { kind: 'abm', actorId: null, text: `Покупка ABM: оплата по заказу №${o.id} найдена в сети, ждём подтверждений` });
        found++;
        try { await check(order(o.id)); } catch (e) { logger.warn?.(`[exchange] заказ ${o.id}: ${e.message}`); }
      }
    }
    return found;
  }

  /** По таймеру: ищем оплаты без хеша, закрываем истёкшие счета, перепроверяем ожидающие подтверждений. */
  async function tick(t = now()) {
    await autodetect(t);
    db.run("UPDATE exchange_orders SET status = 'expired' WHERE status = 'awaiting' AND expires_at < ?", t);
    for (const o of db.all("SELECT o.*, u.username FROM exchange_orders o JOIN users u ON u.id = o.user_id WHERE o.status IN ('confirming','expired') AND o.txid IS NOT NULL ORDER BY o.id LIMIT 50")) {
      try { await check(o); } catch (e) { logger.warn?.(`[exchange] заказ ${o.id}: ${e.message}`); }
    }
  }

  // ---------- Администрирование ----------
  function approve(admin, id, note = '') {
    const o = order(id);
    if (!o || o.status !== 'review') throw new HttpError(400, 'Подтвердить можно только заказ на проверке');
    credit(o, { adminId: admin.id, note: note || o.note });
    return order(id);
  }
  function reject(admin, id, note = '') {
    const o = order(id);
    if (!o || !['review', 'awaiting', 'confirming', 'expired'].includes(o.status)) throw new HttpError(400, 'Этот заказ уже закрыт');
    db.run("UPDATE exchange_orders SET status = 'rejected', admin_id = ?, note = ? WHERE id = ?", admin.id, note || 'Отклонён администратором', id);
    notifications.push(o.user_id, { kind: 'system', actorId: null, text: `Покупка ABM: заказ №${id} отклонён${note ? ` — ${note}` : ''}. Если вы уже оплатили, напишите в поддержку` });
    audit.log('exchange.order_rejected', { actorId: admin.id, targetType: 'exchange_order', targetId: id, meta: { note } });
    return order(id);
  }

  function saveConfig(admin, body) {
    const changed = {};
    const setIf = (k, v) => { if (v !== settings.get(k)) { changed[k] = v; settings.set(k, v); } };
    setIf('exchange_enabled', body.enabled === 'on');
    const price = parseUsd(body.price);
    if (price == null) throw new HttpError(400, 'Неверная цена ABM');
    setIf('exchange_price', price);
    for (const k of ['min_usd', 'max_usd', 'daily_usd', 'review_usd']) {
      const v = parseUsd(body[k]);
      if (v == null) throw new HttpError(400, 'Неверный лимит в долларах');
      setIf(`exchange_${k}`, v);
    }
    const q = Number.parseInt(body.quote_minutes, 10);
    if (!Number.isInteger(q) || q < 10 || q > 1440) throw new HttpError(400, 'Срок счёта — от 10 до 1440 минут');
    setIf('exchange_quote_minutes', q);
    const rows = assetRows();
    for (const k of ASSET_KEYS) {
      const address = String(body[`addr_${k}`] ?? '').trim();
      if (address && !validAddress(k, address)) throw new HttpError(400, `Неверный адрес ${k} (${ASSETS[k].net})`);
      const enabled = body[`on_${k}`] === 'on' ? 1 : 0;
      if (enabled && !address) throw new HttpError(400, `Укажите адрес приёма ${k}, чтобы включить монету`);
      const manual = String(body[`rate_${k}`] ?? '').trim().replace(',', '.');
      if (manual && parseUsd(manual) == null) throw new HttpError(400, `Неверный ручной курс ${k}`);
      const minConf = Math.max(1, Math.min(100, Number.parseInt(body[`conf_${k}`], 10) || ASSETS[k].minConf));
      const r = rows[k];
      if (r.address !== address || r.enabled !== enabled || r.manual_rate !== manual || r.min_conf !== minConf) {
        db.run('UPDATE exchange_assets SET address = ?, enabled = ?, manual_rate = ?, min_conf = ?, updated_at = ?, updated_by = ? WHERE asset = ?', address, enabled, manual, minConf, now(), admin.id, k);
        changed[k] = { address, enabled, manual_rate: manual, min_conf: minConf };
        if (r.address !== address) notifyAdmins(`Покупка ABM: @${admin.username} изменил адрес приёма ${k}. Если это были не вы — срочно проверьте.`);
      }
    }
    if (Object.keys(changed).length) audit.log('exchange.config_changed', { actorId: admin.id, targetType: 'exchange', meta: changed });
    return changed;
  }

  function setStock(admin, abm) {
    if (!Number.isSafeInteger(abm) || abm < 0) throw new HttpError(400, 'Неверный запас ABM');
    const before = settings.get('exchange_stock');
    settings.set('exchange_stock', abm);
    audit.log('exchange.stock_changed', { actorId: admin.id, targetType: 'exchange', meta: { before: formatAbm(before), after: formatAbm(abm) } });
  }

  function stats() {
    return db.get(`SELECT COUNT(*) orders,
      COALESCE(SUM(CASE WHEN status = 'paid' THEN abm END), 0) sold,
      COALESCE(SUM(CASE WHEN status = 'paid' THEN usd_micro END), 0) usd,
      SUM(status = 'review') review, SUM(status IN ('awaiting','confirming')) open
      FROM exchange_orders`);
  }

  return { info, quoteRates, createOrder, order, myOrders, list, submitTx, check, tick, approve, reject, saveConfig, setStock, stats, assetRows };
}
