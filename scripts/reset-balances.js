// Однократное обнуление внутренних балансов ABM (ABM получили ценность, раздачи за активность отменены).
// Каждое списание — запись журнала 'balance_reset' с уникальным ключом: повторный запуск ничего не меняет.
// Заявки на вывод в статусе pending отклоняются без возврата (средства по ним тоже обнуляются).
// Средства в сети Abium (MetaMask) не затрагиваются.
// Использование: npm run abm:reset -- --yes
import { createApp } from '../src/app.js';

if (!process.argv.includes('--yes')) { console.error('Обнуляет ВСЕ балансы ABM. Запустите с флагом --yes'); process.exit(1); }
const TAG = 'reset-2026-12';
const { ctx } = createApp({}, { logger: { info() {}, warn: console.warn, error: console.error } });
const { db, ledger, audit, notifications } = ctx;

const out = db.tx(() => {
  const pend = db.run("UPDATE withdrawals SET status = 'rejected', admin_note = 'Отменено: обнуление балансов ABM', decided_at = ? WHERE status = 'pending'", Date.now()).changes;
  let users = 0, total = 0;
  for (const u of db.all('SELECT id, balance FROM users WHERE balance > 0')) {
    const r = ledger.apply(u.id, -u.balance, 'balance_reset', { ref: TAG, memo: 'ABM получили ценность: прежние награды за активность обнулены', idemKey: `${TAG}:${u.id}` });
    if (r) { users++; total += u.balance; }
  }
  return { pend, users, total };
});
for (const { id } of db.all("SELECT DISTINCT user_id id FROM ledger WHERE kind = 'balance_reset' AND ref = ?", TAG)) {
  if (!db.get("SELECT 1 FROM notifications WHERE user_id = ? AND text LIKE 'Балансы ABM обнулены%'", id)) {
    notifications.push(id, { kind: 'abm', actorId: null, text: 'Балансы ABM обнулены: токен получил ценность. Теперь ABM раздаются раз в неделю в ABM Reward — случайным активным участникам.' });
  }
}
audit.log('admin.balances_reset', { targetType: 'ledger', meta: { users: out.users, total: out.total, pendingWithdrawalsRejected: out.pend, via: 'cli' } });
const bad = ledger.reconcile();
console.log(`Обнулено балансов: ${out.users}, всего ${(out.total / 1e8).toFixed(8)} ABM; отклонено заявок на вывод: ${out.pend}; сверка журнала: ${bad.length ? 'ОШИБКИ ' + bad.length : 'OK'}`);
db.close();
