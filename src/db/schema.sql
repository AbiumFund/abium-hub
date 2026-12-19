-- Abium Hub: схема БД (SQLite). Суммы ABM — целые базовые единицы, 1 ABM = 10^8.

CREATE TABLE IF NOT EXISTS users (
  id                  INTEGER PRIMARY KEY,
  username            TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email               TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash       TEXT NOT NULL,
  role                TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','moderator','admin')),
  avatar_file         TEXT,
  banner_file         TEXT,
  hide_balance        INTEGER NOT NULL DEFAULT 0,
  level_override      INTEGER,
  custom_title        TEXT,
  is_official         INTEGER NOT NULL DEFAULT 0,
  is_system           INTEGER NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','banned')),
  ban_reason          TEXT,
  banned_until        INTEGER,
  email_verified      INTEGER NOT NULL DEFAULT 0,
  display_name        TEXT,
  bio                 TEXT NOT NULL DEFAULT '',
  location            TEXT NOT NULL DEFAULT '',
  website             TEXT NOT NULL DEFAULT '',
  avatar_hue          INTEGER NOT NULL DEFAULT 220,
  totp_secret_enc     TEXT,
  totp_enabled        INTEGER NOT NULL DEFAULT 0,
  totp_last_step      INTEGER NOT NULL DEFAULT 0,
  backup_codes        TEXT NOT NULL DEFAULT '[]',
  balance             INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  reputation          INTEGER NOT NULL DEFAULT 0,
  post_count          INTEGER NOT NULL DEFAULT 0,
  thread_count        INTEGER NOT NULL DEFAULT 0,
  wallet_address      TEXT UNIQUE,
  wallet_linked_at    INTEGER,
  onchain_balance     INTEGER NOT NULL DEFAULT 0,
  onchain_checked_at  INTEGER,
  failed_logins       INTEGER NOT NULL DEFAULT 0,
  locked_until        INTEGER,
  last_seen_at        INTEGER,
  last_login_at       INTEGER,
  last_login_ip       TEXT,
  password_changed_at INTEGER NOT NULL,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id_hash      TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mfa_pending  INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  ip           TEXT,
  user_agent   TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('verify','reset')),
  expires_at INTEGER NOT NULL,
  used_at    INTEGER
);

CREATE TABLE IF NOT EXISTS categories (
  id          INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon        TEXT NOT NULL DEFAULT 'chat',
  color       TEXT NOT NULL DEFAULT '#5b8cff',
  position    INTEGER NOT NULL DEFAULT 0,
  min_abm     INTEGER NOT NULL DEFAULT 0,
  staff_only  INTEGER NOT NULL DEFAULT 0,
  is_hidden   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS threads (
  id                INTEGER PRIMARY KEY,
  category_id       INTEGER NOT NULL REFERENCES categories(id),
  user_id           INTEGER NOT NULL REFERENCES users(id),
  title             TEXT NOT NULL,
  slug              TEXT NOT NULL,
  tags              TEXT NOT NULL DEFAULT '',
  pinned            INTEGER NOT NULL DEFAULT 0,
  locked            INTEGER NOT NULL DEFAULT 0,
  deleted           INTEGER NOT NULL DEFAULT 0,
  views             INTEGER NOT NULL DEFAULT 0,
  reply_count       INTEGER NOT NULL DEFAULT 0,
  last_post_at      INTEGER NOT NULL,
  last_post_user_id INTEGER REFERENCES users(id),
  created_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS threads_cat ON threads(category_id, deleted, pinned DESC, last_post_at DESC);
CREATE INDEX IF NOT EXISTS threads_user ON threads(user_id);

CREATE TABLE IF NOT EXISTS posts (
  id         INTEGER PRIMARY KEY,
  thread_id  INTEGER NOT NULL REFERENCES threads(id),
  user_id    INTEGER NOT NULL REFERENCES users(id),
  body_md    TEXT NOT NULL,
  body_html  TEXT NOT NULL,
  is_first   INTEGER NOT NULL DEFAULT 0,
  like_count INTEGER NOT NULL DEFAULT 0,
  tip_total  INTEGER NOT NULL DEFAULT 0,
  deleted    INTEGER NOT NULL DEFAULT 0,
  edited_at  INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_thread ON posts(thread_id, id);
CREATE INDEX IF NOT EXISTS posts_user ON posts(user_id, created_at);

CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(title, body, post_id UNINDEXED, thread_id UNINDEXED, tokenize = 'unicode61');

CREATE TABLE IF NOT EXISTS post_likes (
  post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS bookmarks (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id  INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, thread_id)
);

CREATE TABLE IF NOT EXISTS reports (
  id          INTEGER PRIMARY KEY,
  post_id     INTEGER NOT NULL REFERENCES posts(id),
  reporter_id INTEGER NOT NULL REFERENCES users(id),
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  resolved_by INTEGER REFERENCES users(id),
  resolved_at INTEGER,
  admin_comment TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE (post_id, reporter_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  actor_id   INTEGER REFERENCES users(id),
  thread_id  INTEGER,
  post_id    INTEGER,
  text       TEXT NOT NULL,
  read_at    INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, read_at, id DESC);

-- Журнал движений ABM. Баланс пользователя = сумма delta; balance_after фиксирует остаток.
CREATE TABLE IF NOT EXISTS ledger (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  delta         INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  kind          TEXT NOT NULL,
  ref           TEXT,
  memo          TEXT NOT NULL DEFAULT '',
  idem_key      TEXT UNIQUE,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, id DESC);

CREATE TABLE IF NOT EXISTS withdrawals (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  amount      INTEGER NOT NULL CHECK (amount > 0),
  address     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','claimed')),
  nonce       TEXT,
  deadline    INTEGER,
  signature   TEXT,
  tx_hash     TEXT,
  admin_id    INTEGER REFERENCES users(id),
  admin_note  TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  decided_at  INTEGER
);
CREATE INDEX IF NOT EXISTS withdrawals_status ON withdrawals(status, id);

CREATE TABLE IF NOT EXISTS wallet_challenges (
  nonce      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address    TEXT NOT NULL,
  message    TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY,
  actor_id    INTEGER REFERENCES users(id),
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   TEXT,
  ip          TEXT,
  meta        TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_created ON audit_log(id DESC);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Друзья: одна строка на пару (user_lo < user_hi). requester_id — кто отправил заявку.
CREATE TABLE IF NOT EXISTS friendships (
  id           INTEGER PRIMARY KEY,
  user_lo      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_hi      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted')),
  created_at   INTEGER NOT NULL,
  accepted_at  INTEGER,
  CHECK (user_lo < user_hi),
  UNIQUE (user_lo, user_hi)
);
CREATE INDEX IF NOT EXISTS friendships_hi ON friendships(user_hi, status);

-- Личные сообщения между друзьями. Текст хранится как есть и экранируется при выводе.
CREATE TABLE IF NOT EXISTS direct_messages (
  id           INTEGER PRIMARY KEY,
  sender_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body         TEXT NOT NULL,
  read_at      INTEGER,
  created_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  forwarded_from INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at   INTEGER,
  edited_at    INTEGER,
  reply_to     INTEGER,
  pinned_at    INTEGER,
  image_file   TEXT,
  image_w      INTEGER,
  image_h      INTEGER
);
CREATE INDEX IF NOT EXISTS dm_pair ON direct_messages(sender_id, recipient_id, id);
CREATE INDEX IF NOT EXISTS dm_inbox ON direct_messages(recipient_id, read_at);

-- Жалобы на участников (из публичного профиля). Фото-доказательство хранится вне /media и видно только команде.
CREATE TABLE IF NOT EXISTS user_reports (
  id          INTEGER PRIMARY KEY,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category    TEXT NOT NULL,
  reason      TEXT NOT NULL DEFAULT '',
  image_file  TEXT,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolved_at INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS user_reports_status ON user_reports(status, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS user_reports_open ON user_reports(reporter_id, target_id) WHERE status = 'open';

-- Личная блокировка: заблокированный не может писать и отправлять заявки в друзья.
CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE INDEX IF NOT EXISTS user_blocks_blocked ON user_blocks(blocked_id);

-- Сообщения из личного чата, приложенные к жалобе. Текст копируется на момент жалобы.
CREATE TABLE IF NOT EXISTS user_report_messages (
  report_id  INTEGER NOT NULL REFERENCES user_reports(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL,
  sender_id  INTEGER NOT NULL,
  body       TEXT NOT NULL,
  sent_at    INTEGER NOT NULL,
  PRIMARY KEY (report_id, message_id)
);

-- Реакция «бегемотик» на сообщение (одна на участника) и сообщения, удалённые «только у себя».
CREATE TABLE IF NOT EXISTS dm_reactions (
  message_id INTEGER NOT NULL REFERENCES direct_messages(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL DEFAULT 'hippo',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE TABLE IF NOT EXISTS dm_hidden (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES direct_messages(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, message_id)
);

-- Личные настройки диалога: закреплён в списке, звук выключен.
CREATE TABLE IF NOT EXISTS dm_chat_prefs (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pinned_at INTEGER,
  muted     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, other_id)
);

-- Приглашение к личному диалогу без дружбы: после принятия можно переписываться.
CREATE TABLE IF NOT EXISTS dm_invites (
  from_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted')),
  note        TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  accepted_at INTEGER,
  PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS dm_invites_to ON dm_invites(to_id, status);

-- Беседы (групповые чаты). Роли: owner, admin, member. Статус участника: active, invited, left, removed.
CREATE TABLE IF NOT EXISTS chats (
  id           INTEGER PRIMARY KEY,
  title        TEXT NOT NULL,
  about        TEXT NOT NULL DEFAULT '',
  hue          INTEGER NOT NULL DEFAULT 220,
  owner_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  invite_token TEXT UNIQUE,
  deleted_at   INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_members (
  chat_id      INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','left','removed')),
  invited_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  last_read_id INTEGER NOT NULL DEFAULT 0,
  muted        INTEGER NOT NULL DEFAULT 0,
  pinned_at    INTEGER,
  joined_at    INTEGER,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
CREATE INDEX IF NOT EXISTS chat_members_user ON chat_members(user_id, status);
CREATE TABLE IF NOT EXISTS chat_messages (
  id             INTEGER PRIMARY KEY,
  chat_id        INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  sender_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind           TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','system')),
  body           TEXT NOT NULL DEFAULT '',
  reply_to       INTEGER,
  forwarded_from INTEGER REFERENCES users(id) ON DELETE SET NULL,
  image_file     TEXT,
  image_w        INTEGER,
  image_h        INTEGER,
  edited_at      INTEGER,
  deleted_at     INTEGER,
  pinned_at      INTEGER,
  updated_at     INTEGER,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_chat ON chat_messages(chat_id, id);
CREATE TABLE IF NOT EXISTS chat_reactions (
  message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE TABLE IF NOT EXISTS chat_hidden (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, message_id)
);

-- Тикеты разработки (доработки, ошибки, задачи) и их обсуждение.
CREATE TABLE IF NOT EXISTS tickets (
  id                INTEGER PRIMARY KEY,
  type              TEXT NOT NULL DEFAULT 'task',
  priority          TEXT NOT NULL DEFAULT 'normal',
  status            TEXT NOT NULL DEFAULT 'new',
  area              TEXT NOT NULL DEFAULT 'other',
  title             TEXT NOT NULL,
  body_md           TEXT NOT NULL,
  body_html         TEXT NOT NULL,
  tags              TEXT NOT NULL DEFAULT '',
  environment       TEXT NOT NULL DEFAULT '',
  author_id         INTEGER NOT NULL REFERENCES users(id),
  assignee_id       INTEGER REFERENCES users(id),
  due_at            INTEGER,
  resolution        TEXT,
  first_response_at INTEGER,
  resolved_at       INTEGER,
  closed_at         INTEGER,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tickets_status ON tickets(status, priority);
CREATE INDEX IF NOT EXISTS tickets_assignee ON tickets(assignee_id, status);
CREATE TABLE IF NOT EXISTS ticket_comments (
  id         INTEGER PRIMARY KEY,
  ticket_id  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  kind       TEXT NOT NULL DEFAULT 'comment',
  body       TEXT NOT NULL DEFAULT '',
  body_html  TEXT,
  meta       TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ticket_comments_t ON ticket_comments(ticket_id, id);
CREATE TABLE IF NOT EXISTS ticket_attachments (
  id         INTEGER PRIMARY KEY,
  ticket_id  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  comment_id INTEGER,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  file       TEXT NOT NULL,
  width      INTEGER,
  height     INTEGER,
  created_at INTEGER NOT NULL
);

-- ABM Reward: еженедельные розыгрыши. week UNIQUE — одна раздача на неделю даже при нескольких процессах.
CREATE TABLE IF NOT EXISTS reward_draws (
  id          INTEGER PRIMARY KEY,
  week        TEXT NOT NULL UNIQUE,
  eligible    INTEGER NOT NULL,
  winners     INTEGER NOT NULL,
  total       INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reward_winners (
  draw_id  INTEGER NOT NULL REFERENCES reward_draws(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount   INTEGER NOT NULL CHECK (amount > 0),
  PRIMARY KEY (draw_id, user_id)
);

-- Справочные данные сайта (правовые документы, реквизиты, уровни, справочники) — в базе, не в коде.
-- Меняются только администратором (2FA), каждая правка — в истории и журнале аудита.
CREATE TABLE IF NOT EXISTS content (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL CHECK (json_valid(value)),
  updated_at  INTEGER NOT NULL,
  updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS content_history (
  id          INTEGER PRIMARY KEY,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL,
  changed_at  INTEGER NOT NULL,
  changed_by  INTEGER
);
CREATE INDEX IF NOT EXISTS content_history_key ON content_history(key, id);
-- История правок неизменяема
CREATE TRIGGER IF NOT EXISTS content_history_no_update BEFORE UPDATE ON content_history BEGIN SELECT RAISE(ABORT, 'content_history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS content_history_no_delete BEFORE DELETE ON content_history BEGIN SELECT RAISE(ABORT, 'content_history is append-only'); END;

-- Покупка ABM за криптовалюту по цене, которую задаёт администратор.
-- Адреса приёма и курсы — в exchange_assets; заказы — в exchange_orders.
-- Каждый хеш транзакции засчитывается один раз (UNIQUE network+txid), сумма заказа уникальна среди открытых
-- заказов этой монеты, поэтому чужой платёж нельзя «присвоить» своему заказу.
CREATE TABLE IF NOT EXISTS exchange_assets (
  asset        TEXT PRIMARY KEY CHECK (asset IN ('BTC','ETH','SOL','USDT','USDC')),
  address      TEXT NOT NULL DEFAULT '',
  enabled      INTEGER NOT NULL DEFAULT 0,
  manual_rate  TEXT NOT NULL DEFAULT '',
  min_conf     INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL DEFAULT 0,
  updated_by   INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS exchange_orders (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  asset        TEXT NOT NULL,
  network      TEXT NOT NULL,
  address      TEXT NOT NULL,
  abm          INTEGER NOT NULL CHECK (abm > 0),
  usd_micro    INTEGER NOT NULL CHECK (usd_micro > 0),
  price_micro  INTEGER NOT NULL CHECK (price_micro > 0),
  rate_micro   INTEGER NOT NULL CHECK (rate_micro > 0),
  amount       TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'awaiting' CHECK (status IN ('awaiting','confirming','review','paid','expired','rejected')),
  txid         TEXT,
  note         TEXT NOT NULL DEFAULT '',
  admin_id     INTEGER REFERENCES users(id),
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  paid_at      INTEGER,
  checked_at   INTEGER
);
CREATE INDEX IF NOT EXISTS exchange_orders_user ON exchange_orders(user_id, id);
CREATE INDEX IF NOT EXISTS exchange_orders_status ON exchange_orders(status, id);
CREATE UNIQUE INDEX IF NOT EXISTS exchange_orders_tx ON exchange_orders(network, txid) WHERE txid IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS exchange_orders_open_amount ON exchange_orders(asset, amount) WHERE status IN ('awaiting','confirming');

-- Одноразовые ссылки из персонального QR: телефон с MetaMask привязывает кошелёк к аккаунту без входа на сайт.
CREATE TABLE IF NOT EXISTS wallet_link_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- Поддержка (DEV-24): обращения участников и переписка с командой
CREATE TABLE IF NOT EXISTS support_requests (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  category      TEXT NOT NULL,
  subject       TEXT NOT NULL,
  order_id      INTEGER REFERENCES exchange_orders(id),
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','closed')),
  assignee_id   INTEGER REFERENCES users(id),
  user_unread   INTEGER NOT NULL DEFAULT 0,
  last_user_at  INTEGER,
  last_staff_at INTEGER,
  closed_at     INTEGER,
  closed_by     INTEGER REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_support_user ON support_requests(user_id, status);
CREATE INDEX IF NOT EXISTS idx_support_status ON support_requests(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_support_order ON support_requests(order_id);
CREATE TABLE IF NOT EXISTS support_messages (
  id          INTEGER PRIMARY KEY,
  request_id  INTEGER NOT NULL REFERENCES support_requests(id) ON DELETE CASCADE,
  author_id   INTEGER NOT NULL REFERENCES users(id),
  is_staff    INTEGER NOT NULL DEFAULT 0,
  body        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_support_msg ON support_messages(request_id, id);

-- Telegram-бот (DEV-31): одноразовые ссылки привязки и входа (храним только хеш токена)
CREATE TABLE IF NOT EXISTS tg_link_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tg_logins (
  id          INTEGER PRIMARY KEY,
  token_hash  TEXT NOT NULL UNIQUE,
  browser_hash TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  user_id     INTEGER REFERENCES users(id) ON DELETE CASCADE,
  ip          TEXT,
  ua          TEXT,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

-- Язык чата с ботом, пока Telegram не привязан к аккаунту (после привязки — users.telegram_lang)
CREATE TABLE IF NOT EXISTS tg_chats (
  chat_id TEXT PRIMARY KEY,
  lang TEXT NOT NULL DEFAULT 'ru'
);

-- Адреса сети Abium, за которыми следит чат: бот присылает новые транзакции (до 5 адресов на чат)
CREATE TABLE IF NOT EXISTS tg_watch (
  chat_id    TEXT NOT NULL,
  address    TEXT NOT NULL,
  last_block INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, address)
);

-- Состояние бота между перезапусками (последняя разосланная новость, тревога по сети)
CREATE TABLE IF NOT EXISTS tg_state (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
