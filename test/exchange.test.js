import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

// DEV-13: оплата находится сама по уникальной сумме счёта, без ввода хеша.
test('покупка ABM: автопоиск оплаты по сумме счёта и автозачисление', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abium-ex-'));
  const ADDR = '0x1111111111111111111111111111111111111111';
  const TX = `0x${'ab'.repeat(32)}`;
  const adapters = {
    incoming: async ({ network, address }) => (network === 'eth' && address === ADDR ? [{ txid: TX, paid: '123450000000000000', time: Date.now() }, { txid: `0x${'cd'.repeat(32)}`, paid: '1', time: Date.now() }] : []),
    eth: async ({ txid }) => (txid === TX ? { found: true, success: true, paid: '123450000000000000', time: Date.now(), confirmations: 20 } : { found: false }),
    btc: async () => ({ found: false }), sol: async () => ({ found: false }),
  };
  const quiet = { info() {}, warn() {}, error: (e) => console.error(e) };
  const { ctx } = createApp({ DB_PATH: ':memory:', DATA_DIR: dataDir, APP_SECRET: 'x'.repeat(40), SITE_URL: 'http://127.0.0.1' }, { logger: quiet, exchangeAdapters: adapters, rateSource: async () => ({}) });
  const t = Date.now();
  ctx.db.run("INSERT INTO users(username, email, password_hash, password_changed_at, created_at, updated_at) VALUES ('buyer', 'b@example.test', 'x', ?, ?, ?)", t, t, t);
  const buyer = ctx.users.byName('buyer');
  ctx.settings.set('exchange_stock', 1000 * 1e8);
  ctx.settings.set('exchange_review_usd', 1e12);
  const ins = (amount) => Number(ctx.db.run(`INSERT INTO exchange_orders(user_id, asset, network, address, abm, usd_micro, price_micro, rate_micro, amount, created_at, expires_at)
    VALUES (?, 'ETH', 'eth', ?, ?, 10000000, 300000, 3000000000, ?, ?, ?)`, buyer.id, ADDR, 10 * 1e8, amount, t - 60_000, t + 3600_000).lastInsertRowid);
  const paidId = ins('123450000000000000');
  const otherId = ins('999990000000000000');
  await ctx.exchange.tick();
  const paid = ctx.exchange.order(paidId);
  assert.equal(paid.txid, TX, 'транзакция найдена без ввода хеша');
  assert.equal(paid.status, 'paid', 'ABM зачислены автоматически');
  assert.equal(ctx.users.byId(buyer.id).balance, 10 * 1e8);
  assert.equal(ctx.exchange.order(otherId).status, 'awaiting', 'чужая сумма не подходит');
  await ctx.exchange.tick();
  assert.equal(ctx.users.byId(buyer.id).balance, 10 * 1e8, 'повторно не зачисляется');
  ctx.db.close();
});
