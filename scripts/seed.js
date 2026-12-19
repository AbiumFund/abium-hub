// Стартовые официальные темы от имени администратора (запускать после admin:create).
// Использование: npm run seed -- <логин администратора>
import { createApp } from '../src/app.js';

const [adminName] = process.argv.slice(2);
const { ctx } = createApp({}, { logger: { info() {}, warn: console.warn, error: console.error } });
const admin = adminName ? ctx.users.byName(adminName) : ctx.db.get("SELECT * FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
if (!admin || admin.role !== 'admin') { console.error('Сначала создайте администратора: npm run admin:create -- <логин> <почта>'); process.exit(1); }

const topics = [
  ['news', 'Добро пожаловать в Abium Hub', `Это официальное сообщество платформы распределённого реестра **Abium**.

Здесь можно:
- обсуждать сеть, ноду и токен **ABM**;
- задавать вопросы и помогать другим;
- получать ABM за вклад: темы, ответы и лайки от участников;
- выводить накопленные ABM в свой EVM-кошелёк.

> ABM — расчётная единица сети и сообщества, а не платёжное средство и не инвестиция.

Начните с раздела **Общее обсуждение** или представьтесь в **Оффтопе**. Рады вам!`, true],
  ['news', 'Как устроен токен ABM: внутренний баланс и вывод в сеть', `У каждого участника есть **внутренний баланс ABM** — на нём мгновенно и без комиссии учитываются награды, чаевые и переводы.

Когда захотите забрать ABM в кошелёк:
1. Привяжите кошелёк в **Кабинет → Кошелёк** (подпись бесплатна, транзакция не отправляется).
2. Создайте заявку на вывод — сумма зарезервируется.
3. После проверки командой нажмите **«Получить в кошелёк»**: вы отправите транзакцию в контракт \`ABMRewards\` с одноразовым подписанным ваучером.

Параметры токена — на странице [Токен ABM](/token).`, true],
  ['help', 'Как защитить аккаунт: 2FA и правила безопасности', `Аккаунт хранит ABM, поэтому:

- включите **двухфакторную защиту** (Кабинет → Безопасность) и сохраните резервные коды;
- используйте длинный уникальный пароль — фразу из нескольких слов;
- команда **никогда** не просит сид-фразу, приватный ключ или перевод ABM «для проверки»;
- проверяйте список активных сеансов и завершайте незнакомые.

Нашли уязвимость — напишите команде лично, не публикуйте детали.`, true],
  ['testnet', 'Запуск ноды Abium в regtest: пошагово', `Требования: Go 1.22+, Python 3.9+ для эталонного прототипа.

\`\`\`bash
cd src/go && go run ./cmd/abiumd -datadir ../../build/abium-leveldb
\`\`\`

RPC поднимается на \`http://127.0.0.1:27122\`: \`GET /status\`, \`POST /mine\`, защищённые \`/wallet/new\`, \`/tx/submit\`, \`/balance\`.

Делитесь логами и вопросами в этой теме.`, false],
  ['ideas', 'Идеи для дорожной карты сообщества', `Что добавить в Abium Hub дальше? Пишите идеи ответами — лучшие попадут в план, а авторы получат чаевые ABM от команды.`, false],
];

let created = 0;
for (const [slug, title, body, pin] of topics) {
  const cat = ctx.forum.categoryBySlug(slug);
  if (ctx.db.get('SELECT 1 FROM threads WHERE title = ?', title)) continue;
  ctx.db.run('UPDATE posts SET created_at = created_at - 60000 WHERE user_id = ?', admin.id); // обходим антифлуд-паузу скрипта
  const r = ctx.forum.createThread(admin, { category: cat.id, title, body, tags: '' });
  if (pin) ctx.db.run('UPDATE threads SET pinned = 1 WHERE id = ?', r.threadId);
  created++;
}
console.log(`Создано тем: ${created}`);
ctx.db.close();
