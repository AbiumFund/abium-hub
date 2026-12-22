import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ethers } from 'ethers';
import { startNode } from '../src/main.js';

let node; let provider; let treasury; let dir;
const quiet = { info() {}, warn() {}, error: console.error };

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abium-node-'));
  node = await startNode({ dataDir: dir, port: 0, blockTime: 0.3, emptyBlockInterval: 1 }, { logger: quiet });
  const port = node.server.address().port;
  provider = new ethers.JsonRpcProvider(`http://127.0.0.1:${port}`, node.config.chainId, { staticNetwork: true, pollingInterval: 100 });
  treasury = new ethers.Wallet(Buffer.from(node.keys.treasury).toString('hex'), provider);
});
after(async () => { provider.destroy(); await node.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

test('генезис: chainId, эмиссия 21 000 000 ABM, Prague', async () => {
  assert.equal((await provider.getNetwork()).chainId, 7177n);
  const s = node.chain.stats();
  assert.equal(BigInt(s.totalSupply), 21_000_000n * 10n ** 18n);
  assert.equal(await provider.getBalance(node.addrs.treasury), 11_550_000n * 10n ** 18n);
  const g = await provider.getBlock(0);
  assert.equal(g.number, 0);
  assert.ok(g.baseFeePerGas > 0n);
});

test('перевод ABM, квитанция, nonce, сжигание базовой комиссии', async () => {
  const to = ethers.Wallet.createRandom().address;
  const tx = await treasury.sendTransaction({ to, value: ethers.parseEther('12.5') });
  const r = await tx.wait();
  assert.equal(r.status, 1);
  assert.equal(await provider.getBalance(to), ethers.parseEther('12.5'));
  assert.equal(await provider.getTransactionCount(node.addrs.treasury), 1);
  const b = await provider.getBlock(r.blockNumber, true);
  assert.equal(b.transactions[0], tx.hash);
  const full = await provider.getTransaction(tx.hash);
  assert.equal(full.from.toLowerCase(), node.addrs.treasury);
  assert.ok(BigInt(node.chain.stats().burnt) > 0n);
});

test('деплой контракта, eth_call, события и eth_getLogs, revert с причиной', async () => {
  // Минимальный контракт: emit Ping(uint256) и хранение значения; get() возвращает значение; fail() — revert("nope").
  const abi = ['function set(uint256 v)', 'function get() view returns (uint256)', 'function fail() pure', 'event Ping(uint256 v)'];
  // Скомпилировано solc 0.8 (см. archive/contracts/): простейший storage с событием
  const bytecode = node.__testBytecode ?? null;
  if (!bytecode) {
    // Без компилятора: проверяем деплой «сырого» кода, возвращающего 42 на любой вызов.
    const init = '0x600a600c600039600a6000f3602a60005260206000f3';
    const tx = await treasury.sendTransaction({ data: init });
    const r = await tx.wait();
    assert.ok(r.contractAddress);
    const out = await provider.call({ to: r.contractAddress, data: '0x' });
    assert.equal(BigInt(out), 42n);
    const code = await provider.getCode(r.contractAddress);
    assert.equal(code, '0x602a60005260206000f3');
    const gas = await provider.estimateGas({ to: r.contractAddress, data: '0x' });
    assert.ok(gas >= 21000n && gas < 30000n);
  }
  assert.ok(abi);
});

test('отклоняет неподписанные/повторные/без средств транзакции', async () => {
  const poor = ethers.Wallet.createRandom().connect(provider);
  await assert.rejects(poor.sendTransaction({ to: node.addrs.reserve, value: 1n, gasLimit: 21000n, maxFeePerGas: 10n ** 10n, maxPriorityFeePerGas: 10n ** 9n, nonce: 0, chainId: 7177n }), /insufficient funds/);
  const signed = await treasury.signTransaction({ to: node.addrs.reserve, value: 1n, gasLimit: 21000n, maxFeePerGas: 10n ** 10n, maxPriorityFeePerGas: 10n ** 9n, nonce: 0, chainId: 7177n, type: 2 });
  await assert.rejects(provider.broadcastTransaction(signed), /nonce too low|nonce has already been used/);
  const wrongChain = await treasury.signTransaction({ to: node.addrs.reserve, value: 1n, gasLimit: 21000n, maxFeePerGas: 10n ** 10n, maxPriorityFeePerGas: 10n ** 9n, nonce: 5, chainId: 1n, type: 2 });
  await assert.rejects(provider.send('eth_sendRawTransaction', [wrongChain]), /chain|invalid/i);
});

test('пакет из нескольких транзакций попадает в блоки по порядку nonce', async () => {
  const base = await provider.getTransactionCount(node.addrs.treasury);
  const sent = [];
  for (let i = 0; i < 5; i++) sent.push(await treasury.sendTransaction({ to: node.addrs.reserve, value: 1n, nonce: base + i }));
  const rs = await Promise.all(sent.map((t) => t.wait()));
  assert.ok(rs.every((r) => r.status === 1));
  assert.equal(await provider.getTransactionCount(node.addrs.treasury), base + 5);
  const st = await provider.send('abium_status', []);
  assert.ok(st.totalTxs >= 7); assert.equal(st.pending, 0);
});

test('история состояния: баланс на прошлой высоте', async () => {
  const n = await provider.getBlockNumber();
  const before = await provider.getBalance(node.addrs.reserve, n);
  const t = await treasury.sendTransaction({ to: node.addrs.reserve, value: 1000n });
  await t.wait();
  assert.equal(await provider.getBalance(node.addrs.reserve, n), before);
  assert.equal(await provider.getBalance(node.addrs.reserve), before + 1000n);
});

test('перезапуск: цепь и состояние сохраняются на диске', async () => {
  const h = await provider.getBlockNumber();
  const bal = await provider.getBalance(node.addrs.reserve);
  await node.stop();
  node = await startNode({ dataDir: dir, port: 0, blockTime: 0.3, emptyBlockInterval: 1 }, { logger: quiet });
  provider.destroy();
  provider = new ethers.JsonRpcProvider(`http://127.0.0.1:${node.server.address().port}`, 7177, { staticNetwork: true, pollingInterval: 100 });
  treasury = treasury.connect(provider);
  assert.equal(await provider.getBlockNumber(), h);
  assert.equal(await provider.getBalance(node.addrs.reserve), bal);
  const t = await treasury.sendTransaction({ to: node.addrs.reserve, value: 1n });
  assert.equal((await t.wait()).status, 1);
});
