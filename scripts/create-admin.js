// Создаёт (или повышает до админа) аккаунт администратора.
// Использование: npm run admin:create -- <логин> <почта>
// Пароль генерируется случайно и записывается в ADMIN_ACCESS.local.txt (файл в .gitignore, права 600).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createApp } from '../src/app.js';
import { ROOT } from '../src/config.js';

const [username = 'abium_admin', email] = process.argv.slice(2);
if (!email) {
  console.error('Использование: npm run admin:create -- <логин> <почта>');
  process.exit(1);
}
const { ctx } = createApp({}, { logger: { info() {}, warn: console.warn, error: console.error } });
const { users, db, settings } = ctx;

const words = ['delta', 'river', 'orbit', 'cedar', 'hippo', 'nova', 'atlas', 'ember', 'quartz', 'lumen', 'pixel', 'tundra'];
const password = `${Array.from({ length: 4 }, () => words[crypto.randomInt(words.length)]).join('-')}-${crypto.randomInt(1000, 9999)}`;

let user = users.byLogin(email) ?? users.byName(username);
if (user) {
  await users.setPassword(user.id, password);
  db.run("UPDATE users SET role = 'admin', status = 'active', email_verified = 1, failed_logins = 0, locked_until = NULL WHERE id = ?", user.id);
} else {
  const wasOpen = settings.get('registration_open');
  user = await users.register({ username, email, password }, { role: 'admin', verified: true });
  if (!wasOpen) settings.set('registration_open', false);
}
ctx.audit.log('admin.role_changed', { targetType: 'user', targetId: user.id, meta: { to: 'admin', via: 'cli' } });

const file = path.join(ROOT, 'ADMIN_ACCESS.local.txt');
fs.writeFileSync(file, `Abium Hub — доступ администратора\n\nАдрес:  ${ctx.config.siteUrl}/login\nЛогин:  ${user.username}\nПочта:  ${email}\nПароль: ${password}\n\nПосле первого входа: Кабинет → Безопасность → смените пароль и включите 2FA.\nЗатем удалите этот файл.\n`, { mode: 0o600 });
console.log(`Администратор @${user.username} готов. Данные для входа: ${file}`);
db.close();
