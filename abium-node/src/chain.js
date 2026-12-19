// Ядро сети Abium: состояние (Merkle Patricia Trie), исполнение EVM (хардфорк Prague),
// мемпул, производство и подпись блоков (Proof of Authority, один валидатор), индексация квитанций и событий.
import { createCustomCommon, Mainnet, Hardfork } from '@ethereumjs/common';
import { MerkleStateManager } from '@ethereumjs/statemanager';
import { createMPT } from '@ethereumjs/mpt';
import { createVM, buildBlock, estimateGas as vmEstimateGas } from '@ethereumjs/vm';
import { createBlock, createBlockFromRLP, createGenesisBlockHeader } from '@ethereumjs/block';
import { createTxFromRLP, createTx } from '@ethereumjs/tx';
import {
  Account, Address, bytesToHex, hexToBytes, bigIntToHex, createAddressFromString, createAddressFromPrivateKey,
  randomBytes, concatBytes, utf8ToBytes, toChecksumAddress,
} from '@ethereumjs/util';
import { secp256k1 } from 'ethereum-cryptography/secp256k1.js';
import { keccak256 } from 'ethereum-cryptography/keccak.js';

export const WEI = 10n ** 18n;
const GWEI = 10n ** 9n;
const lower = (a) => (a ? String(a).toLowerCase() : a);

export class RpcError extends Error {
  constructor(code, message, data) { super(message); this.code = code; this.data = data; }
}

/** Простой мьютекс: исполнение EVM и сборка блока не должны пересекаться. */
function createLock() {
  let tail = Promise.resolve();
  return (fn) => { const run = tail.then(fn, fn); tail = run.catch(() => {}); return run; };
}

export async function createChain({ store, config, keys, logger = console }) {
  const common = createCustomCommon({ chainId: Number(config.chainId), name: 'abium' }, Mainnet, { hardfork: Hardfork.Prague });
  const validatorKey = keys.validator;
  const validator = createAddressFromPrivateKey(validatorKey);
  const lock = createLock();
  const startedAt = Date.now();

  // ---------- Блоки: кэш декодированных блоков ----------
  const blockCache = new Map();
  function blockByNumber(n) {
    n = Number(n);
    if (blockCache.has(n)) return blockCache.get(n);
    const row = store.get('SELECT rlp FROM blocks WHERE number = ?', n);
    if (!row) return null;
    const b = createBlockFromRLP(new Uint8Array(row.rlp), { common });
    blockCache.set(n, b);
    if (blockCache.size > 512) blockCache.delete(blockCache.keys().next().value);
    return b;
  }
  const hashCache = new Map();
  /** Для опкода BLOCKHASH: EVM запрашивает только hash(). */
  const blockchain = {
    async getBlock(n) {
      n = Number(n);
      let h = hashCache.get(n);
      if (!h) { const row = store.get('SELECT hash FROM blocks WHERE number = ?', n); if (!row) throw new Error(`block ${n} not found`); h = hexToBytes(row.hash); hashCache.set(n, h); if (hashCache.size > 1024) hashCache.delete(hashCache.keys().next().value); }
      return { hash: () => h };
    },
    async putBlock() {},
    shallowCopy() { return this; },
  };

  async function stateManagerAt(root) {
    const trie = await createMPT({ db: store.trieDB, useKeyHashing: true, root });
    return new MerkleStateManager({ trie, common });
  }

  // ---------- Генезис ----------
  let head;
  const headNumber = store.meta.get('head');
  if (headNumber == null) {
    const genesis = config.genesis;
    const sm = await stateManagerAt();
    await sm.checkpoint();
    let total = 0n;
    for (const [addr, { balance, label }] of Object.entries(genesis.alloc)) {
      const v = BigInt(balance);
      total += v;
      await sm.putAccount(createAddressFromString(addr), new Account(0n, v));
      if (label) store.run('INSERT OR IGNORE INTO accounts_seen(address, first_block, label) VALUES (?, 0, ?)', lower(addr), label);
    }
    await sm.commit();
    await sm.flush?.();
    const root = await sm.getStateRoot();
    const base = createGenesisBlockHeader(common, root).toJSON();
    const block = createBlock({
      header: {
        ...base, timestamp: BigInt(genesis.timestamp), gasLimit: BigInt(config.gasLimit),
        baseFeePerGas: GWEI, extraData: utf8ToBytes(genesis.extraData).slice(0, 32), coinbase: validator.toString(), difficulty: 0n,
      },
    }, { common });
    persistBlock(block, [], { burnt: 0n, rewards: 0n });
    store.meta.set('total_supply', total.toString());
    store.meta.set('genesis_hash', bytesToHex(block.hash()));
    head = block;
    logger.info?.(`[abium] Генезис создан: ${bytesToHex(block.hash())}, эмиссия ${total / WEI} ABM`);
  } else {
    head = blockByNumber(Number(headNumber));
  }

  const sm = await stateManagerAt(head.header.stateRoot);
  const vm = await createVM({ common, stateManager: sm, blockchain });

  // ---------- Сохранение блока ----------
  function persistBlock(block, results, { burnt, rewards }) {
    const hash = bytesToHex(block.hash());
    const sig = secp256k1.sign(block.hash(), validatorKey);
    const signature = bytesToHex(concatBytes(sig.toCompactRawBytes(), new Uint8Array([sig.recovery + 27])));
    const rlp = block.serialize();
    const n = Number(block.header.number);
    store.tx(() => {
      store.run(`INSERT INTO blocks(number, hash, parent_hash, timestamp, miner, gas_used, gas_limit, base_fee, tx_count, size, burnt, rewards, signature, rlp)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      n, hash, bytesToHex(block.header.parentHash), Number(block.header.timestamp), lower(block.header.coinbase.toString()),
      block.header.gasUsed.toString(), block.header.gasLimit.toString(), (block.header.baseFeePerGas ?? 0n).toString(),
      block.transactions.length, rlp.length, burnt.toString(), rewards.toString(), signature, rlp);
      let logIndex = 0;
      block.transactions.forEach((tx, i) => {
        const r = results[i];
        const from = lower(tx.getSenderAddress().toString());
        const to = tx.to ? lower(tx.to.toString()) : null;
        const created = r.createdAddress ? lower(r.createdAddress.toString()) : null;
        const prevCum = i ? results[i - 1].receipt.cumulativeBlockGasUsed : 0n;
        const gasUsed = r.receipt.cumulativeBlockGasUsed - prevCum;
        const price = effectivePrice(tx, block.header.baseFeePerGas ?? 0n);
        store.run(`INSERT INTO txs(hash, block_number, tx_index, from_addr, to_addr, contract_addr, value, nonce, type, status, gas_used, cumulative_gas, effective_price, method, error, logs_bloom, raw)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        bytesToHex(tx.hash()), n, i, from, to, created, tx.value.toString(), Number(tx.nonce), tx.type, r.receipt.status,
        gasUsed.toString(), r.receipt.cumulativeBlockGasUsed.toString(), price.toString(),
        tx.data.length >= 4 ? bytesToHex(tx.data.slice(0, 4)) : null,
        r.execResult.exceptionError ? String(r.execResult.exceptionError.error ?? r.execResult.exceptionError) : null,
        bytesToHex(r.receipt.bitvector), tx.serialize());
        for (const [addrBytes, topics, data] of r.receipt.logs) {
          const t = topics.map(bytesToHex);
          store.run('INSERT INTO logs(block_number, tx_hash, tx_index, log_index, address, topic0, topic1, topic2, topic3, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            n, bytesToHex(tx.hash()), i, logIndex++, lower(bytesToHex(addrBytes)), t[0] ?? null, t[1] ?? null, t[2] ?? null, t[3] ?? null, bytesToHex(data));
        }
        for (const a of [from, to].filter(Boolean)) store.run('INSERT OR IGNORE INTO accounts_seen(address, first_block) VALUES (?, ?)', a, n);
        if (created) store.run('INSERT INTO accounts_seen(address, first_block, is_contract) VALUES (?, ?, 1) ON CONFLICT(address) DO UPDATE SET is_contract = 1', created, n);
      });
      store.meta.set('head', n);
    });
    blockCache.set(n, block);
  }

  const effectivePrice = (tx, baseFee) => (tx.type >= 2 ? baseFee + tx.getEffectivePriorityFee(baseFee) : tx.gasPrice);

  // ---------- Мемпул ----------
  const pool = new Map(); // hash -> { tx, from, nonce, tip, raw, at }
  const MAX_POOL = 5000;
  const nextBaseFee = () => head.header.calcNextBaseFee();

  async function stateNonce(addr) { return (await sm.getAccount(addr))?.nonce ?? 0n; }
  async function stateBalance(addr) { return (await sm.getAccount(addr))?.balance ?? 0n; }

  async function addRawTx(rawHex) {
    let tx;
    try { tx = createTxFromRLP(hexToBytes(rawHex), { common }); } catch (e) { throw new RpcError(-32602, `invalid transaction: ${e.message}`); }
    if (tx.type === 3) throw new RpcError(-32602, 'blob transactions are not supported on Abium');
    if (!tx.isSigned()) throw new RpcError(-32602, 'transaction is not signed');
    if (tx.type === 0 && !tx.supports(1559) && tx.common.chainId() !== common.chainId()) throw new RpcError(-32602, 'invalid chain id');
    if (tx.type === 0 && tx.v !== undefined && tx.v < 35n) throw new RpcError(-32602, 'only replay-protected (EIP-155) transactions are allowed');
    const errs = tx.getValidationErrors();
    if (errs.length) throw new RpcError(-32602, `invalid transaction: ${errs.join('; ')}`);
    if (tx.gasLimit > head.header.gasLimit) throw new RpcError(-32000, 'exceeds block gas limit');
    if (rawHex.length > 2 + 2 * 128 * 1024) throw new RpcError(-32000, 'oversized data');
    return lock(async () => {
      const hash = bytesToHex(tx.hash());
      if (pool.has(hash) || store.get('SELECT 1 FROM txs WHERE hash = ?', hash)) throw new RpcError(-32000, 'already known');
      const from = tx.getSenderAddress();
      const baseFee = nextBaseFee();
      const maxFee = tx.type >= 2 ? tx.maxFeePerGas : tx.gasPrice;
      if (maxFee < baseFee) throw new RpcError(-32000, `max fee per gas less than block base fee: maxFeePerGas: ${maxFee}, baseFee: ${baseFee}`);
      const nonce = await stateNonce(from);
      if (tx.nonce < nonce) throw new RpcError(-32000, `nonce too low: next nonce ${nonce}, tx nonce ${tx.nonce}`);
      if (tx.nonce > nonce + 64n) throw new RpcError(-32000, 'nonce too high');
      const balance = await stateBalance(from);
      if (balance < tx.getUpfrontCost()) throw new RpcError(-32000, `insufficient funds for gas * price + value: balance ${balance}, tx cost ${tx.getUpfrontCost()}`);
      const tip = tx.type >= 2 ? tx.getEffectivePriorityFee(baseFee) : tx.gasPrice - baseFee;
      const fromS = lower(from.toString());
      for (const [h, p] of pool) {
        if (p.from === fromS && p.nonce === tx.nonce) {
          if (tip < (p.tip * 11n) / 10n) throw new RpcError(-32000, 'replacement transaction underpriced');
          pool.delete(h);
        }
      }
      if (pool.size >= MAX_POOL) throw new RpcError(-32000, 'txpool is full');
      pool.set(hash, { tx, from: fromS, nonce: tx.nonce, tip, raw: rawHex, at: Date.now() });
      return hash;
    });
  }

  function pendingNonce(addr, stateN) {
    let n = stateN;
    const mine = [...pool.values()].filter((p) => p.from === lower(addr)).map((p) => p.nonce).sort((a, b) => (a < b ? -1 : 1));
    for (const x of mine) if (x === n) n++;
    return n;
  }

  // ---------- Производство блоков ----------
  let producing = false;
  let lastBlockAt = Date.now();
  async function produceBlock() {
    if (producing) return null;
    producing = true;
    try {
      return await lock(async () => {
        const parent = head;
        const timestamp = BigInt(Math.max(Math.floor(Date.now() / 1000), Number(parent.header.timestamp) + 1));
        const builder = await buildBlock(vm, {
          parentBlock: parent,
          headerData: {
            timestamp, coinbase: validator.toString(), gasLimit: BigInt(config.gasLimit),
            mixHash: keccak256(concatBytes(parent.header.mixHash ?? new Uint8Array(32), randomBytes(32))),
            extraData: utf8ToBytes('Abium PoA'),
          },
          blockOpts: { putBlockIntoBlockchain: false, calcDifficultyFromHeader: parent.header },
        });
        const baseFee = parent.header.calcNextBaseFee();
        // Очередь: по отправителям, по nonce; среди готовых — с наибольшим чаевым.
        const bySender = new Map();
        for (const [h, p] of pool) { if (!bySender.has(p.from)) bySender.set(p.from, []); bySender.get(p.from).push({ h, ...p }); }
        for (const list of bySender.values()) list.sort((a, b) => (a.nonce < b.nonce ? -1 : 1));
        const expected = new Map();
        for (const from of bySender.keys()) expected.set(from, await stateNonce(createAddressFromString(from)));
        const results = [];
        const included = [];
        const drop = [];
        let gasLeft = BigInt(config.gasLimit);
        while (true) {
          let best = null;
          for (const [from, list] of bySender) {
            while (list.length && list[0].nonce < expected.get(from)) drop.push(list.shift().h);
            const c = list[0];
            if (!c || c.nonce !== expected.get(from)) continue;
            const maxFee = c.tx.type >= 2 ? c.tx.maxFeePerGas : c.tx.gasPrice;
            if (maxFee < baseFee) continue;
            if (!best || c.tip > best.tip) best = c;
          }
          if (!best) break;
          bySender.get(best.from).shift();
          if (best.tx.gasLimit > gasLeft) continue;
          try {
            const r = await builder.addTransaction(best.tx);
            results.push(r); included.push(best.h);
            gasLeft = BigInt(config.gasLimit) - builder.gasUsed;
            expected.set(best.from, best.nonce + 1n);
          } catch (e) {
            logger.warn?.(`[abium] tx ${best.h.slice(0, 12)}… отклонена: ${e.message}`);
            drop.push(best.h);
            bySender.set(best.from, []);
          }
        }
        const { block } = await builder.build();
        let burnt = 0n; let rewards = 0n;
        block.transactions.forEach((tx, i) => {
          const prev = i ? results[i - 1].receipt.cumulativeBlockGasUsed : 0n;
          const used = results[i].receipt.cumulativeBlockGasUsed - prev;
          const bf = block.header.baseFeePerGas ?? 0n;
          burnt += used * bf;
          rewards += used * (effectivePrice(tx, bf) - bf);
        });
        persistBlock(block, results, { burnt, rewards });
        if (burnt) store.meta.set('burnt', (BigInt(store.meta.get('burnt') ?? '0') + burnt).toString());
        for (const h of [...included, ...drop]) pool.delete(h);
        head = block;
        lastBlockAt = Date.now();
        return block;
      });
    } finally { producing = false; }
  }

  let timer = null;
  function startProducing() {
    const blockMs = config.blockTime * 1000;
    const idleMs = config.emptyBlockInterval * 1000;
    timer = setInterval(() => {
      const since = Date.now() - lastBlockAt;
      if ((pool.size && since >= blockMs) || since >= idleMs) {
        produceBlock().catch((e) => logger.error?.(`[abium] ошибка сборки блока: ${e.stack || e.message}`));
      }
    }, 250);
    timer.unref?.();
  }
  const stopProducing = () => { clearInterval(timer); timer = null; };

  // ---------- Состояние на высоте ----------
  function resolveBlockTag(tag = 'latest') {
    if (tag && typeof tag === 'object') {
      if (tag.blockHash) { const r = store.get('SELECT number FROM blocks WHERE hash = ?', lower(tag.blockHash)); if (!r) throw new RpcError(-32001, 'block not found'); return r.number; }
      tag = tag.blockNumber ?? 'latest';
    }
    if (tag === 'latest' || tag === 'pending' || tag === 'safe' || tag === 'finalized' || tag == null) return Number(head.header.number);
    if (tag === 'earliest') return 0;
    if (/^0x[0-9a-f]+$/i.test(tag)) {
      const n = Number(BigInt(tag));
      if (n > Number(head.header.number)) throw new RpcError(-32001, 'header not found');
      return n;
    }
    throw new RpcError(-32602, `invalid block tag: ${tag}`);
  }
  async function stateAt(tag) {
    const n = resolveBlockTag(tag);
    if (n === Number(head.header.number)) return { sm, block: head, n };
    const b = blockByNumber(n);
    return { sm: await stateManagerAt(b.header.stateRoot), block: b, n };
  }

  async function getAccount(addr, tag) {
    return lock(async () => {
      const { sm: s } = await stateAt(tag);
      const a = await s.getAccount(createAddressFromString(addr));
      return a ?? new Account();
    });
  }
  const getBalance = async (addr, tag) => (await getAccount(addr, tag)).balance;
  async function getNonce(addr, tag) {
    const n = (await getAccount(addr, tag)).nonce;
    return tag === 'pending' ? pendingNonce(addr, n) : n;
  }
  async function getCode(addr, tag) {
    return lock(async () => { const { sm: s } = await stateAt(tag); return s.getCode(createAddressFromString(addr)); });
  }
  async function getStorageAt(addr, slot, tag) {
    return lock(async () => {
      const { sm: s } = await stateAt(tag);
      const key = hexToBytes(`0x${BigInt(slot).toString(16).padStart(64, '0')}`);
      const v = await s.getStorage(createAddressFromString(addr), key);
      return `0x${Buffer.from(v).toString('hex').padStart(64, '0')}`;
    });
  }

  /** eth_call: исполнение на копии состояния, изменения откатываются. */
  async function call(params = {}, tag) {
    return lock(async () => {
      const { sm: base, block } = await stateAt(tag);
      const s = base === sm ? await stateManagerAt(head.header.stateRoot) : base;
      const cvm = await createVM({ common, stateManager: s, blockchain });
      const pseudo = createBlock({ header: { ...block.header.toJSON(), number: block.header.number + 1n, timestamp: BigInt(Math.floor(Date.now() / 1000)), baseFeePerGas: 0n } }, { common, skipConsensusFormatValidation: true });
      const r = await cvm.evm.runCall({
        caller: params.from ? createAddressFromString(params.from) : Address.zero?.() ?? createAddressFromString('0x0000000000000000000000000000000000000000'),
        to: params.to ? createAddressFromString(params.to) : undefined,
        data: hexToBytes(params.data ?? params.input ?? '0x'),
        value: params.value ? BigInt(params.value) : 0n,
        gasLimit: params.gas ? BigInt(params.gas) : BigInt(config.gasLimit),
        gasPrice: 0n,
        block: pseudo,
        skipBalance: true,
      });
      if (r.execResult.exceptionError) {
        const data = bytesToHex(r.execResult.returnValue ?? new Uint8Array());
        const msg = r.execResult.exceptionError.error === 'revert' ? `execution reverted${decodeRevert(data)}` : String(r.execResult.exceptionError.error);
        throw new RpcError(3, msg, data);
      }
      return bytesToHex(r.execResult.returnValue);
    });
  }

  async function estimate(params = {}) {
    return lock(async () => {
      const s = await stateManagerAt(head.header.stateRoot);
      const evm = await createVM({ common, stateManager: s, blockchain });
      const from = params.from ? createAddressFromString(params.from) : createAddressFromString('0x0000000000000000000000000000000000000000');
      const nonce = (await s.getAccount(from))?.nonce ?? 0n;
      const baseFee = nextBaseFee();
      const tx = createTx({
        type: 2, nonce, to: params.to || undefined, data: params.data ?? params.input ?? '0x', value: params.value ? BigInt(params.value) : 0n,
        gasLimit: params.gas ? BigInt(params.gas) : BigInt(config.gasLimit), maxFeePerGas: baseFee * 2n + GWEI, maxPriorityFeePerGas: GWEI, chainId: common.chainId(),
      }, { common, freeze: false });
      const pseudo = createBlock({ header: { ...head.header.toJSON(), number: head.header.number + 1n, timestamp: BigInt(Math.floor(Date.now() / 1000)), baseFeePerGas: baseFee, gasUsed: 0n } }, { common, skipConsensusFormatValidation: true });
      try {
        return await vmEstimateGas(evm, { tx, sender: from, block: pseudo, skipBalance: true, skipNonce: true, skipBlockGasLimitValidation: true, skipHardForkValidation: true });
      } catch (e) {
        // Данные revert берём из пробного вызова — чтобы кошельки показали понятную причину (как geth).
        let data = e.returnValue ? bytesToHex(e.returnValue) : undefined;
        if (!data) {
          try {
            const s2 = await stateManagerAt(head.header.stateRoot);
            const vm2 = await createVM({ common, stateManager: s2, blockchain });
            const r = await vm2.evm.runCall({ caller: from, to: params.to ? createAddressFromString(params.to) : undefined, data: hexToBytes(params.data ?? params.input ?? '0x'), value: params.value ? BigInt(params.value) : 0n, gasLimit: BigInt(config.gasLimit), gasPrice: 0n, block: pseudo, skipBalance: true });
            if (r.execResult.exceptionError?.error === 'revert') data = bytesToHex(r.execResult.returnValue);
          } catch { /* ignore */ }
        }
        throw new RpcError(3, `${data || /revert/i.test(e.message) ? 'execution reverted' : e.message}${data ? decodeRevert(data) : ''}`, data);
      }
    });
  }

  // ---------- Чтение блоков, транзакций, квитанций, событий ----------
  const qty = (v) => bigIntToHex(BigInt(v));
  function blockJson(n, full = false) {
    const b = blockByNumber(n);
    if (!b) return null;
    const h = b.header.toJSON();
    const row = store.get('SELECT hash, size, signature, burnt, rewards FROM blocks WHERE number = ?', Number(n));
    const txs = full ? store.all('SELECT * FROM txs WHERE block_number = ? ORDER BY tx_index', Number(n)).map((t) => txJson(t, b)) : store.all('SELECT hash FROM txs WHERE block_number = ? ORDER BY tx_index', Number(n)).map((t) => t.hash);
    return {
      number: qty(b.header.number), hash: row.hash, parentHash: h.parentHash, nonce: h.nonce, sha3Uncles: h.uncleHash, logsBloom: h.logsBloom,
      transactionsRoot: h.transactionsTrie, stateRoot: h.stateRoot, receiptsRoot: h.receiptTrie, miner: lower(h.coinbase), difficulty: '0x0', totalDifficulty: '0x0',
      extraData: h.extraData, size: qty(row.size), gasLimit: h.gasLimit, gasUsed: h.gasUsed, timestamp: h.timestamp, transactions: txs, uncles: [],
      baseFeePerGas: h.baseFeePerGas, mixHash: h.mixHash, withdrawalsRoot: h.withdrawalsRoot, withdrawals: [], blobGasUsed: h.blobGasUsed, excessBlobGas: h.excessBlobGas,
      parentBeaconBlockRoot: h.parentBeaconBlockRoot, requestsHash: h.requestsHash,
      abium: { signature: row.signature, validator: lower(validator.toString()), burnt: qty(row.burnt), rewards: qty(row.rewards) },
    };
  }
  function txJson(row, block) {
    const tx = createTxFromRLP(new Uint8Array(row.raw), { common });
    const j = tx.toJSON();
    const b = block ?? blockByNumber(row.block_number);
    return {
      ...j, hash: row.hash, type: qty(tx.type), from: row.from_addr, to: row.to_addr, input: j.data, gas: j.gasLimit,
      gasPrice: qty(row.effective_price), blockHash: bytesToHex(b.hash()), blockNumber: qty(row.block_number), transactionIndex: qty(row.tx_index),
      chainId: qty(common.chainId()), v: j.v, r: j.r, s: j.s, yParity: tx.type >= 1 ? j.v : undefined,
    };
  }
  function pendingTxJson(p) {
    const j = p.tx.toJSON();
    return { ...j, hash: bytesToHex(p.tx.hash()), type: qty(p.tx.type), from: p.from, to: p.tx.to ? lower(p.tx.to.toString()) : null, input: j.data, gas: j.gasLimit, blockHash: null, blockNumber: null, transactionIndex: null, chainId: qty(common.chainId()) };
  }
  function getTransaction(hash) {
    hash = lower(hash);
    const row = store.get('SELECT * FROM txs WHERE hash = ?', hash);
    if (row) return txJson(row);
    const p = pool.get(hash);
    return p ? pendingTxJson(p) : null;
  }
  function logJson(l, blockHash) {
    return {
      address: l.address, topics: [l.topic0, l.topic1, l.topic2, l.topic3].filter(Boolean), data: l.data, blockNumber: qty(l.block_number),
      transactionHash: l.tx_hash, transactionIndex: qty(l.tx_index), blockHash: blockHash ?? store.get('SELECT hash FROM blocks WHERE number = ?', l.block_number).hash,
      logIndex: qty(l.log_index), removed: false,
    };
  }
  function getReceipt(hash) {
    const row = store.get('SELECT * FROM txs WHERE hash = ?', lower(hash));
    if (!row) return null;
    const bh = store.get('SELECT hash FROM blocks WHERE number = ?', row.block_number).hash;
    const logs = store.all('SELECT * FROM logs WHERE tx_hash = ? ORDER BY log_index', row.hash).map((l) => logJson(l, bh));
    return {
      transactionHash: row.hash, transactionIndex: qty(row.tx_index), blockHash: bh, blockNumber: qty(row.block_number), from: row.from_addr, to: row.to_addr,
      cumulativeGasUsed: qty(row.cumulative_gas), gasUsed: qty(row.gas_used), effectiveGasPrice: qty(row.effective_price), contractAddress: row.contract_addr,
      logs, logsBloom: row.logs_bloom, status: qty(row.status), type: qty(row.type),
    };
  }
  function getLogs(f = {}) {
    let from; let to;
    if (f.blockHash) { from = to = resolveBlockTag({ blockHash: f.blockHash }); } else { from = resolveBlockTag(f.fromBlock ?? 'latest'); to = resolveBlockTag(f.toBlock ?? 'latest'); }
    if (to - from > 50_000) throw new RpcError(-32005, 'block range too large (max 50000)');
    const where = ['block_number BETWEEN ? AND ?']; const p = [from, to];
    const addrs = f.address ? (Array.isArray(f.address) ? f.address : [f.address]).map(lower) : [];
    if (addrs.length) { where.push(`address IN (${addrs.map(() => '?').join(',')})`); p.push(...addrs); }
    (f.topics ?? []).forEach((t, i) => {
      if (t == null) return;
      const list = (Array.isArray(t) ? t : [t]).map(lower);
      if (!list.length) return;
      where.push(`topic${i} IN (${list.map(() => '?').join(',')})`); p.push(...list);
    });
    const rows = store.all(`SELECT * FROM logs WHERE ${where.join(' AND ')} ORDER BY block_number, log_index LIMIT 10001`, ...p);
    if (rows.length > 10000) throw new RpcError(-32005, 'query returned more than 10000 results');
    return rows.map((l) => logJson(l));
  }

  function feeHistory(count, newest, percentiles = []) {
    const last = resolveBlockTag(newest);
    const n = Math.max(1, Math.min(1024, Number(count)));
    const first = Math.max(0, last - n + 1);
    const baseFees = []; const ratios = []; const rewards = [];
    for (let i = first; i <= last; i++) {
      const b = blockByNumber(i);
      baseFees.push(qty(b.header.baseFeePerGas ?? 0n));
      ratios.push(Number(b.header.gasUsed) / Number(b.header.gasLimit));
      if (percentiles.length) {
        const tips = store.all('SELECT effective_price FROM txs WHERE block_number = ?', i).map((t) => BigInt(t.effective_price) - (b.header.baseFeePerGas ?? 0n)).sort((a, c) => (a < c ? -1 : 1));
        rewards.push(percentiles.map((pc) => qty(tips.length ? tips[Math.min(tips.length - 1, Math.floor((pc / 100) * tips.length))] : 0n)));
      }
    }
    baseFees.push(qty(blockByNumber(last).header.calcNextBaseFee()));
    return { oldestBlock: qty(first), baseFeePerGas: baseFees, gasUsedRatio: ratios, ...(percentiles.length ? { reward: rewards } : {}), baseFeePerBlobGas: baseFees.map(() => '0x1'), blobGasUsedRatio: ratios.map(() => 0) };
  }

  // ---------- Статистика для обозревателя ----------
  function stats() {
    const h = Number(head.header.number);
    const recent = store.all('SELECT number, timestamp, tx_count, gas_used FROM blocks WHERE number > ? ORDER BY number', Math.max(0, h - 100));
    const span = recent.length > 1 ? recent[recent.length - 1].timestamp - recent[0].timestamp : 0;
    const txsRecent = recent.slice(1).reduce((s, b) => s + b.tx_count, 0);
    const dayAgo = Math.floor(Date.now() / 1000) - 86400;
    return {
      chainId: config.chainId, chainName: config.chainName, height: h, headHash: bytesToHex(head.hash()), headTimestamp: Number(head.header.timestamp),
      validator: lower(validator.toString()), baseFee: (head.header.baseFeePerGas ?? 0n).toString(), nextBaseFee: nextBaseFee().toString(),
      gasLimit: head.header.gasLimit.toString(), pending: pool.size,
      avgBlockTime: recent.length > 1 ? span / (recent.length - 1) : null, tps: span ? txsRecent / span : 0,
      totalTxs: store.get('SELECT COUNT(*) c FROM txs').c, txs24h: store.get('SELECT COUNT(*) c FROM txs t JOIN blocks b ON b.number = t.block_number WHERE b.timestamp >= ?', dayAgo).c,
      accounts: store.get('SELECT COUNT(*) c FROM accounts_seen').c, contracts: store.get('SELECT COUNT(*) c FROM accounts_seen WHERE is_contract = 1').c,
      totalSupply: store.meta.get('total_supply'), burnt: store.meta.get('burnt') ?? '0',
      genesisHash: store.meta.get('genesis_hash'), uptime: Math.round((Date.now() - startedAt) / 1000), hardfork: 'prague', consensus: 'Proof of Authority',
      client: `AbiumNode/v1.0.0/${process.platform}-${process.arch}/node${process.versions.node}`,
    };
  }

  return {
    common, config, store, validator: lower(validator.toString()), get head() { return head; },
    addRawTx, produceBlock, startProducing, stopProducing, pool,
    resolveBlockTag, blockByNumber, blockJson, getTransaction, getReceipt, getLogs, feeHistory,
    getBalance, getNonce, getCode, getStorageAt, call, estimate, stats, pendingTxJson,
    nextBaseFee, qty, toChecksumAddress, lower,
  };
}

/** Error(string) из revert-данных — для понятных сообщений. */
function decodeRevert(hex) {
  if (!hex || !hex.startsWith('0x08c379a0') || hex.length < 138) return '';
  try {
    const len = Number(BigInt(`0x${hex.slice(74, 138)}`));
    return `: ${Buffer.from(hex.slice(138, 138 + len * 2), 'hex').toString('utf8')}`;
  } catch { return ''; }
}
