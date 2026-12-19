// Назначает или снимает администратора. Работает только на сервере: на сайте админы друг друга не трогают.
// Использование: npm run admin:role -- <логин> grant|revoke
import { createApp } from '../src/app.js';

const [username, action] = process.argv.slice(2);
if (!username || !['grant', 'revoke'].includes(action)) {
  console.error('Использование: npm run admin:role -- <логин> grant|revoke');
  process.exit(1);
}
const { ctx } = createApp({}, { logger: { info() {}, warn: console.warn, error: console.error } });
const user = ctx.users.byName(username);
if (!user) { console.error(`Нет пользователя @${username}`); process.exit(1); }
const to = action === 'grant' ? 'admin' : 'user';
if (action === 'revoke' && user.role !== 'admin') { console.error(`@${user.username} не администратор`); process.exit(1); }
if (action === 'revoke' && ctx.db.get("SELECT COUNT(*) c FROM users WHERE role = 'admin' AND status = 'active'").c <= 1) {
  console.error('Это последний администратор — сначала назначьте другого'); process.exit(1);
}
ctx.db.run('UPDATE users SET role = ?, dev_rank = 0, updated_at = ? WHERE id = ?', to, Date.now(), user.id);
if (action === 'revoke') ctx.db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
ctx.audit.log('admin.role_changed', { targetType: 'user', targetId: user.id, meta: { from: user.role, to, via: 'cli' } });
console.log(`@${user.username}: ${to === 'admin' ? 'назначен администратором' : 'снят с администраторов (сеансы завершены)'}`);
ctx.db.close();
