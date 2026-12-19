// Хранилище ноды Abium: SQLite (node:sqlite).
//  - kv            — узлы Merkle Patricia Trie (состояние аккаунтов, код, storage). Узлы не удаляются,
//                    поэтому доступно состояние на любой высоте (архивная нода).
//  - blocks/txs/logs — индекс блоков, транзакций, квитанций и событий для RPC и обозревателя.
//  - meta           — голова цепи и служебные значения.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v BLOB NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS blocks (
  number      INTEGER PRIMARY KEY,
  hash        TEXT NOT NULL UNIQUE,
  parent_hash TEXT NOT NULL,
  timestamp   INTEGER NOT NULL,
  miner       TEXT NOT NULL,
  gas_used    TEXT NOT NULL,
  gas_limit   TEXT NOT NULL,
  base_fee    TEXT NOT NULL,
  tx_count    INTEGER NOT NULL,
  size        INTEGER NOT NULL,
  burnt       TEXT NOT NULL DEFAULT '0',
  rewards     TEXT NOT NULL DEFAULT '0',
  signature   TEXT NOT NULL,
  rlp         BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS txs (
  hash            TEXT PRIMARY KEY,
  block_number    INTEGER NOT NULL,
  tx_index        INTEGER NOT NULL,
  from_addr       TEXT NOT NULL,
  to_addr         TEXT,
  contract_addr   TEXT,
  value           TEXT NOT NULL,
  nonce           INTEGER NOT NULL,
  type            INTEGER NOT NULL,
  status          INTEGER NOT NULL,
  gas_used        TEXT NOT NULL,
  cumulative_gas  TEXT NOT NULL,
  effective_price TEXT NOT NULL,
  method          TEXT,
  error           TEXT,
  logs_bloom      TEXT NOT NULL,
  raw             BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS txs_block ON txs(block_number, tx_index);
CREATE INDEX IF NOT EXISTS txs_from ON txs(from_addr, block_number DESC);
CREATE INDEX IF NOT EXISTS txs_to ON txs(to_addr, block_number DESC);
CREATE INDEX IF NOT EXISTS txs_contract ON txs(contract_addr);
CREATE TABLE IF NOT EXISTS logs (
  block_number INTEGER NOT NULL,
  tx_hash      TEXT NOT NULL,
  tx_index     INTEGER NOT NULL,
  log_index    INTEGER NOT NULL,
  address      TEXT NOT NULL,
  topic0 TEXT, topic1 TEXT, topic2 TEXT, topic3 TEXT,
  data         TEXT NOT NULL,
  PRIMARY KEY (block_number, log_index)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS logs_address ON logs(address, block_number);
CREATE INDEX IF NOT EXISTS logs_topic0 ON logs(topic0, block_number);
CREATE TABLE IF NOT EXISTS accounts_seen (address TEXT PRIMARY KEY, first_block INTEGER NOT NULL, is_contract INTEGER NOT NULL DEFAULT 0, label TEXT);
`;

export function openStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = path.join(dataDir, 'chain.db');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA cache_size = -65536;');
  db.exec(SCHEMA);
  try { fs.chmodSync(file, 0o600); } catch { /* ignore */ }

  const cache = new Map();
  const q = (sql) => { let st = cache.get(sql); if (!st) { st = db.prepare(sql); cache.set(sql, st); } return st; };
  const get = (sql, ...p) => q(sql).get(...p);
  const all = (sql, ...p) => q(sql).all(...p);
  const run = (sql, ...p) => q(sql).run(...p);
  let depth = 0;
  const tx = (fn) => {
    if (depth) return fn();
    db.exec('BEGIN IMMEDIATE'); depth++;
    try { const out = fn(); depth--; db.exec('COMMIT'); return out; } catch (e) { depth--; db.exec('ROLLBACK'); throw e; }
  };

  // Ключи trie хранятся как строки (hex), значения — байты или строки (как их отдаёт MPT).
  const enc = (v) => (typeof v === 'string' ? `s:${v}` : v);
  const dec = (v) => (v == null ? undefined : typeof v === 'string' ? v.slice(2) : new Uint8Array(v));
  const keyOf = (k) => (typeof k === 'string' ? k : Buffer.from(k).toString('hex'));

  /** Реализация интерфейса DB из @ethereumjs/util поверх таблицы kv. */
  class TrieDB {
    async get(k) { return dec(get('SELECT v FROM kv WHERE k = ?', keyOf(k))?.v); }
    async put(k, v) { run('INSERT OR REPLACE INTO kv(k, v) VALUES (?, ?)', keyOf(k), enc(v)); }
    async del(k) { run('DELETE FROM kv WHERE k = ?', keyOf(k)); }
    async batch(ops) {
      tx(() => {
        for (const op of ops) {
          if (op.type === 'put') run('INSERT OR REPLACE INTO kv(k, v) VALUES (?, ?)', keyOf(op.key), enc(op.value));
          else run('DELETE FROM kv WHERE k = ?', keyOf(op.key));
        }
      });
    }
    shallowCopy() { return this; }
    async open() {}
  }

  return {
    db, get, all, run, tx,
    trieDB: new TrieDB(),
    meta: {
      get: (k) => get('SELECT v FROM meta WHERE k = ?', k)?.v,
      set: (k, v) => run('INSERT OR REPLACE INTO meta(k, v) VALUES (?, ?)', k, String(v)),
    },
    close: () => db.close(),
  };
}
