import { now } from '../db/index.js';

export const AUDIT_LABELS = {
  'ticket.created': 'Создан тикет разработки',
  'ticket.status': 'Изменён статус тикета',
  'ticket.assigned': 'Назначен исполнитель тикета',
  'ticket.edited': 'Изменён тикет',
  'user.level_up': 'Новый уровень участника',
  'automod.blocked': 'Автомодерация: текст отклонён',
  'automod.image_rejected': 'Автомодерация: фото отклонено',
  'media.updated': 'Обновлён аватар/шапка',
  'media.removed': 'Удалён аватар/шапка',
  'admin.level_set': 'Изменён особый уровень',
  'auth.register': 'Регистрация',
  'auth.login': 'Вход',
  'auth.login_failed': 'Неудачный вход',
  'auth.locked': 'Аккаунт временно заблокирован (перебор пароля)',
  'auth.logout': 'Выход',
  'auth.password_changed': 'Смена пароля',
  'auth.password_reset': 'Сброс пароля по почте',
  'auth.2fa_enabled': 'Включена 2FA',
  'auth.2fa_disabled': 'Отключена 2FA',
  'auth.backup_code_used': 'Использован резервный код 2FA',
  'auth.sessions_revoked': 'Завершены другие сеансы',
  'wallet.linked': 'Привязан кошелёк',
  'wallet.unlinked': 'Отвязан кошелёк',
  'abm.tip': 'Чаевые',
  'abm.withdraw_requested': 'Заявка на вывод',
  'admin.withdraw_approved': 'Вывод одобрен',
  'admin.withdraw_rejected': 'Вывод отклонён',
  'admin.balance_adjusted': 'Корректировка баланса',
  'admin.role_changed': 'Смена роли',
  'admin.user_banned': 'Бан',
  'admin.user_unbanned': 'Разбан',
  'admin.2fa_reset': 'Сброс 2FA пользователю',
  'admin.sessions_revoked': 'Сброс сеансов пользователя',
  'admin.settings_changed': 'Изменение настроек',
  'admin.category_saved': 'Раздел сохранён',
  'admin.category_deleted': 'Раздел удалён',
  'mod.thread_updated': 'Модерация темы',
  'mod.post_deleted': 'Удаление сообщения',
  'mod.report_closed': 'Жалоба закрыта',
};

export function createAudit(db) {
  const hooks = []; // подписчики (Telegram-бот): новые тикеты, заявки на вывод, итоги раздачи
  return {
    onLog(fn) { hooks.push(fn); },
    log(action, { actorId = null, targetType = null, targetId = null, ip = null, meta = {} } = {}) {
      db.run(
        'INSERT INTO audit_log(actor_id, action, target_type, target_id, ip, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        actorId, action, targetType, targetId == null ? null : String(targetId), ip, JSON.stringify(meta), now(),
      );
      for (const fn of hooks) { try { fn(action, { actorId, targetType, targetId, meta }); } catch { /* бот не должен ломать сайт */ } }
    },
    list({ limit = 50, offset = 0, action = null, actorId = null } = {}) {
      const where = [];
      const params = [];
      if (action) { where.push('a.action LIKE ?'); params.push(`${action}%`); }
      if (actorId) { where.push('(a.actor_id = ? OR (a.target_type = \'user\' AND a.target_id = ?))'); params.push(actorId, String(actorId)); }
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = db.prepare(`SELECT COUNT(*) c FROM audit_log a ${w}`).get(...params).c;
      const rows = db.prepare(`SELECT a.*, u.username actor FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ${w} ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
      return { total, rows: rows.map((r) => ({ ...r, label: AUDIT_LABELS[r.action] ?? r.action, meta: JSON.parse(r.meta) })) };
    },
  };
}
