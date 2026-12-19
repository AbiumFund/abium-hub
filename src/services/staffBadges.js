// DEV-28: что ждёт команду — красные счётчики у «Админ-панели» и в её меню.
// Каждый видит только то, к чему у него есть доступ (деньги — только админы, тикеты — разработчики).
import { canTickets } from './tickets.js';

export function createStaffBadges(db) {
  return function staffBadges(u) {
    const out = { reports: 0, support: 0, tickets: 0, withdrawals: 0, exchange: 0, total: 0 };
    if (!u || !['admin', 'moderator'].includes(u.role)) return out;
    const admin = u.role === 'admin';
    out.reports = db.get("SELECT (SELECT COUNT(*) FROM user_reports WHERE status = 'open') + (SELECT COUNT(DISTINCT post_id) FROM reports WHERE status = 'open') c").c;
    out.support = db.get(`SELECT COUNT(*) c FROM support_requests WHERE status = 'open'${admin ? '' : " AND category NOT IN ('order','wallet')"}`).c;
    if (canTickets(u)) out.tickets = db.get("SELECT COUNT(*) c FROM tickets WHERE status = 'new'").c;
    if (admin) {
      out.withdrawals = db.get("SELECT COUNT(*) c FROM withdrawals WHERE status = 'pending'").c;
      out.exchange = db.get("SELECT COUNT(*) c FROM exchange_orders WHERE status = 'review'").c;
    }
    out.total = out.reports + out.support + out.tickets + out.withdrawals + out.exchange;
    return out;
  };
}
