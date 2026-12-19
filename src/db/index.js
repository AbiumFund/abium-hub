import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;`);
  db.exec(fs.readFileSync(path.join(here, 'schema.sql'), 'utf8'));
  // Миграции для уже созданных баз
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  const addCol = (name, def) => { if (!cols.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${def}`); };
  // Роль «Владелец» упразднена: главная роль — администратор, админов назначают только на сервере.
  if (cols.has('is_owner')) db.exec('ALTER TABLE users DROP COLUMN is_owner');
  addCol('avatar_file', 'TEXT');
  addCol('banner_file', 'TEXT');
  addCol('avatar_frame', "TEXT NOT NULL DEFAULT ''");
  // Telegram-бот (DEV-31): привязанный чат, язык бота, уведомления
  addCol('telegram_id', 'TEXT');
  addCol('telegram_username', 'TEXT');
  addCol('telegram_lang', "TEXT NOT NULL DEFAULT 'ru'");
  addCol('telegram_notify', 'INTEGER NOT NULL DEFAULT 1');
  addCol('telegram_site', 'INTEGER NOT NULL DEFAULT 1');    // пересылать уведомления сайта
  addCol('telegram_tickets', 'INTEGER NOT NULL DEFAULT 1'); // команде: новые тикеты, выводы, сбои сети
  for (const [name, def] of [['news', 'INTEGER NOT NULL DEFAULT 1'], ['kb', "TEXT NOT NULL DEFAULT ''"]]) {
    if (!db.prepare('PRAGMA table_info(tg_chats)').all().some((c) => c.name === name)) db.exec(`ALTER TABLE tg_chats ADD COLUMN ${name} ${def}`);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_telegram_id ON users(telegram_id) WHERE telegram_id IS NOT NULL');
  addCol('hide_balance', 'INTEGER NOT NULL DEFAULT 0');
  addCol('hide_online', 'INTEGER NOT NULL DEFAULT 0');
  addCol('level_override', 'INTEGER');
  addCol('custom_title', 'TEXT');
  addCol('is_official', 'INTEGER NOT NULL DEFAULT 0');
  addCol('is_system', 'INTEGER NOT NULL DEFAULT 0');
  const dmCols = new Set(db.prepare('PRAGMA table_info(direct_messages)').all().map((c) => c.name));
  for (const [name, def] of [['deleted_at', 'INTEGER'], ['forwarded_from', 'INTEGER REFERENCES users(id) ON DELETE SET NULL'], ['updated_at', 'INTEGER'], ['edited_at', 'INTEGER'], ['reply_to', 'INTEGER'], ['pinned_at', 'INTEGER'], ['image_file', 'TEXT'], ['image_w', 'INTEGER'], ['image_h', 'INTEGER']]) {
    if (!dmCols.has(name)) db.exec(`ALTER TABLE direct_messages ADD COLUMN ${name} ${def}`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS dm_updated ON direct_messages(updated_at)');
  for (const t of ['reports', 'user_reports']) {
    if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'admin_comment')) db.exec(`ALTER TABLE ${t} ADD COLUMN admin_comment TEXT`);
  }
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'level_reached')) db.exec('ALTER TABLE users ADD COLUMN level_reached INTEGER NOT NULL DEFAULT 1');
  // DEV-26: у уведомления своя ссылка — куда вести по клику
  if (!db.prepare('PRAGMA table_info(notifications)').all().some((c) => c.name === 'link')) db.exec('ALTER TABLE notifications ADD COLUMN link TEXT');
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'dev_rank')) db.exec('ALTER TABLE users ADD COLUMN dev_rank INTEGER NOT NULL DEFAULT 0');
  if (!db.prepare('PRAGMA table_info(sessions)').all().some((c) => c.name === 'remember')) {
    db.exec('ALTER TABLE sessions ADD COLUMN remember INTEGER NOT NULL DEFAULT 0');
    // Старые «долгие» сессии (30 дней) — это вход с галочкой «Запомнить меня».
    db.exec('UPDATE sessions SET remember = 1 WHERE expires_at - created_at > 86400000');
  }
  if (!db.prepare('PRAGMA table_info(dm_reactions)').all().some((c) => c.name === 'emoji')) db.exec("ALTER TABLE dm_reactions ADD COLUMN emoji TEXT NOT NULL DEFAULT 'hippo'");

  let depth = 0;
  /** Транзакция с BEGIN IMMEDIATE (запись блокируется сразу — без гонок балансов). Вложенные вызовы — savepoint. */
  db.tx = (fn) => {
    const sp = `sp${depth}`;
    db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    depth++;
    try {
      const out = fn();
      depth--;
      db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
      return out;
    } catch (err) {
      depth--;
      db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw err;
    }
  };

  const cache = new Map();
  /** Кэш подготовленных выражений. */
  db.q = (sql) => {
    let st = cache.get(sql);
    if (!st) { st = db.prepare(sql); cache.set(sql, st); }
    return st;
  };
  db.get = (sql, ...p) => db.q(sql).get(...p);
  db.all = (sql, ...p) => db.q(sql).all(...p);
  db.run = (sql, ...p) => db.q(sql).run(...p);
  return db;
}

export const now = () => Date.now();
