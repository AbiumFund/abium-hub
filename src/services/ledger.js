import { now } from '../db/index.js';
import crypto from 'node:crypto';
import { HttpError, formatAbm } from '../lib/util.js';

const WITHDRAW_STATUS = { pending: ['На проверке', 'warn'], approved: ['Одобрено, ждёт получения', 'ok'], rejected: ['Отклонено', 'danger'], claimed: ['Получено в кошелёк', 'ok'] };
const ORDER_STATUS_SHORT = { awaiting: ['Ожидает оплаты', 'warn'], confirming: ['Ждём подтверждений сети', 'warn'], review: ['На проверке', 'warn'], paid: ['Зачислено', 'ok'], expired: ['Счёт истёк', 'danger'], rejected: ['Отклонён', 'danger'] };
const EXPLORERS = { btc: 'https://mempool.space/tx/', eth: 'https://etherscan.io/tx/', sol: 'https://solscan.io/tx/' };
/** Хэш операции во внутреннем журнале: постоянный идентификатор, по которому её можно найти и назвать поддержке. */
export const opHash = (r) => `0x${crypto.createHash('sha256').update(`abium-ledger:${r.id}:${r.user_id}:${r.delta}:${r.created_at}`).digest('hex')}`;

export const LEDGER_LABELS = {
  signup_bonus: 'Бонус за регистрацию',
  thread_reward: 'Награда за тему',
  post_reward: 'Награда за ответ',
  like_reward: 'Награда за лайк',
  tip_in: 'Чаевые получены',
  tip_out: 'Чаевые отправлены',
  withdraw_hold: 'Вывод в сеть (резерв)',
  withdraw_refund: 'Возврат резерва вывода',
  admin_adjust: 'Корректировка администратором',
  weekly_reward: 'ABM Reward — еженедельная раздача',
  balance_reset: 'Обнуление баланса: ABM получили ценность',
  chain_deposit: 'Пополнение из сети Abium',
  exchange_buy: 'Покупка ABM',
};

/**
 * Внутренний реестр ABM. Каждое изменение баланса — строка в ledger внутри той же транзакции,
 * что и обновление users.balance; CHECK (balance >= 0) в БД не даёт уйти в минус даже при ошибке в коде.
 * idem_key защищает от повторного начисления (двойной клик, повтор запроса).
 */
export function createLedger(db, settings) {
  function apply(userId, delta, kind, { ref = null, memo = '', idemKey = null } = {}) {
    if (!Number.isSafeInteger(delta) || delta === 0) throw new Error('invalid delta');
    return db.tx(() => {
      if (idemKey && db.get('SELECT 1 FROM ledger WHERE idem_key = ?', idemKey)) return null;
      const u = db.get('SELECT balance FROM users WHERE id = ?', userId);
      if (!u) throw new HttpError(404, 'Пользователь не найден');
      const after = u.balance + delta;
      if (after < 0) throw new HttpError(400, 'Недостаточно ABM на балансе');
      db.run('UPDATE users SET balance = ?, updated_at = ? WHERE id = ?', after, now(), userId);
      const r = db.run(
        'INSERT INTO ledger(user_id, delta, balance_after, kind, ref, memo, idem_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        userId, delta, after, kind, ref, memo, idemKey, now(),
      );
      return { id: Number(r.lastInsertRowid), balance: after };
    });
  }


  function transfer(fromId, toId, amount, { memo = '', ref = null, idemKey = null } = {}) {
    if (fromId === toId) throw new HttpError(400, 'Нельзя отправить ABM самому себе');
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new HttpError(400, 'Неверная сумма');
    return db.tx(() => {
      // Суточный лимит переводов и чаевых с одного аккаунта (проверка внутри той же транзакции — без гонок)
      const dayMax = settings?.get('transfer_daily_max') ?? 0;
      if (dayMax > 0 && !(idemKey && db.get('SELECT 1 FROM ledger WHERE idem_key = ?', `${idemKey}:out`))) {
        const sent = -db.get("SELECT COALESCE(SUM(delta), 0) s FROM ledger WHERE user_id = ? AND kind = 'tip_out' AND created_at > ?", fromId, now() - 86400_000).s;
        if (sent + amount > dayMax) throw new HttpError(429, `Лимит переводов — ${formatAbm(dayMax)} ABM за сутки. Сегодня можно отправить ещё ${formatAbm(Math.max(0, dayMax - sent))} ABM.`);
      }
      const out = apply(fromId, -amount, 'tip_out', { memo, ref: ref ?? `user:${toId}`, idemKey: idemKey && `${idemKey}:out` });
      if (!out) return null;
      apply(toId, amount, 'tip_in', { memo, ref: ref ?? `user:${fromId}`, idemKey: idemKey && `${idemKey}:in` });
      return out;
    });
  }

  function history(userId, { limit = 25, offset = 0 } = {}) {
    const total = db.get('SELECT COUNT(*) c FROM ledger WHERE user_id = ?', userId).c;
    const rows = db.all('SELECT * FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', userId, limit, offset);
    return { total, rows: rows.map(decorate) };
  }

  /**
   * Подробности операции: хэш, статус и, если операция связана с блокчейном, хэш транзакции в сети.
   * Вывод — транзакция в сети Abium; покупка ABM — платёж в сети выбранной монеты.
   */
  function decorate(r) {
    const out = { ...r, label: LEDGER_LABELS[r.kind] ?? r.kind, hash: opHash(r), status: 'Выполнено', statusTone: 'ok', tx: null, details: null };
    const [kind, rawId] = String(r.ref ?? '').split(':');
    const id = Number(rawId);
    if (kind === 'withdrawal' && id) {
      const w = db.get('SELECT id, status, address, tx_hash, admin_note FROM withdrawals WHERE id = ? AND user_id = ?', id, r.user_id);
      if (w) {
        if (r.kind === 'withdraw_hold') { [out.status, out.statusTone] = WITHDRAW_STATUS[w.status] ?? [w.status, 'warn']; }
        out.details = { type: 'withdrawal', id: w.id, address: w.address, note: w.admin_note };
        if (w.tx_hash) out.tx = { hash: w.tx_hash, network: 'Abium Network', url: `/network/tx/${w.tx_hash}`, internal: true };
      }
    } else if (kind === 'exchange' && id) {
      const o = db.get('SELECT id, status, asset, network, txid, amount FROM exchange_orders WHERE id = ? AND user_id = ?', id, r.user_id);
      if (o) {
        [out.status, out.statusTone] = ORDER_STATUS_SHORT[o.status] ?? [o.status, 'warn'];
        out.details = { type: 'exchange', id: o.id, asset: o.asset };
        if (o.txid) out.tx = { hash: o.txid, network: o.asset, url: EXPLORERS[o.network] ? EXPLORERS[o.network] + o.txid : null, internal: false };
      }
    } else if (kind === 'post' && id) {
      out.details = { type: 'post', id };
    }
    return out;
  }

  /** Одна операция участника (для страницы подробностей). */
  function operation(userId, id) {
    const r = db.get('SELECT * FROM ledger WHERE id = ? AND user_id = ?', Number(id), userId);
    return r ? decorate(r) : null;
  }

  /** Сверка: users.balance должен совпадать с суммой журнала. Используется в админке и тестах. */
  function reconcile() {
    return db.all(`SELECT u.id, u.username, u.balance, COALESCE(SUM(l.delta), 0) ledger_sum
      FROM users u LEFT JOIN ledger l ON l.user_id = u.id GROUP BY u.id HAVING u.balance != ledger_sum`);
  }

  return { apply, transfer, history, operation, reconcile };
}
