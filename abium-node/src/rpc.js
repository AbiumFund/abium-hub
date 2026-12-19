// JSON-RPC 2.0 ноды Abium: совместим с Ethereum (MetaMask, ethers, Hardhat), плюс методы abium_* для обозревателя.
import http from 'node:http';
import { bytesToHex, hexToBytes } from '@ethereumjs/util';
import { keccak256 } from 'ethereum-cryptography/keccak.js';
import { RpcError } from './chain.js';

const MAX_BODY = 5 * 1024 * 1024;
const MAX_BATCH = 100;

export function createRpc(chain, { logger = console } = {}) {
  const { qty, lower } = chain;
  const addr = (a) => {
    if (typeof a !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(a)) throw new RpcError(-32602, `invalid address: ${a}`);
    return a;
  };
  const hash32 = (h) => {
    if (typeof h !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(h)) throw new RpcError(-32602, `invalid hash: ${h}`);
    return h;
  };
  const headQty = () => qty(chain.head.header.number);
  const gasPrice = () => chain.nextBaseFee() + 10n ** 9n;

  const methods = {
    web3_clientVersion: () => chain.stats().client,
    web3_sha3: ([data]) => bytesToHex(keccak256(hexToBytes(data ?? '0x'))),
    net_version: () => String(chain.config.chainId),
    net_listening: () => true,
    net_peerCount: () => '0x0',
    eth_chainId: () => qty(chain.config.chainId),
    eth_protocolVersion: () => '0x44',
    eth_syncing: () => false,
    eth_mining: () => true,
    eth_hashrate: () => '0x0',
    eth_coinbase: () => chain.validator,
    eth_accounts: () => [],
    eth_blockNumber: () => headQty(),
    eth_gasPrice: () => qty(gasPrice()),
    eth_maxPriorityFeePerGas: () => qty(10n ** 9n),
    eth_blobBaseFee: () => '0x1',
    eth_feeHistory: ([count, newest, pct]) => chain.feeHistory(Number(count), newest, pct ?? []),
    eth_getBalance: async ([a, tag]) => qty(await chain.getBalance(addr(a), tag)),
    eth_getTransactionCount: async ([a, tag]) => qty(await chain.getNonce(addr(a), tag)),
    eth_getCode: async ([a, tag]) => bytesToHex(await chain.getCode(addr(a), tag)),
    eth_getStorageAt: async ([a, slot, tag]) => chain.getStorageAt(addr(a), slot, tag),
    eth_call: async ([tx, tag]) => chain.call(tx ?? {}, tag),
    eth_estimateGas: async ([tx]) => qty(await chain.estimate(tx ?? {})),
    eth_sendRawTransaction: async ([raw]) => {
      if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]+$/.test(raw)) throw new RpcError(-32602, 'invalid raw transaction');
      return chain.addRawTx(raw);
    },
    eth_getTransactionByHash: ([h]) => chain.getTransaction(hash32(h)),
    eth_getTransactionReceipt: ([h]) => chain.getReceipt(hash32(h)),
    eth_getBlockByNumber: ([tag, full]) => {
      if (tag === 'pending') tag = 'latest';
      let n;
      try { n = chain.resolveBlockTag(tag); } catch (e) { if (e.code === -32001) return null; throw e; }
      return chain.blockJson(n, Boolean(full));
    },
    eth_getBlockByHash: ([h, full]) => {
      const row = chain.store.get('SELECT number FROM blocks WHERE hash = ?', lower(hash32(h)));
      return row ? chain.blockJson(row.number, Boolean(full)) : null;
    },
    eth_getBlockTransactionCountByNumber: ([tag]) => qty(chain.store.get('SELECT tx_count FROM blocks WHERE number = ?', chain.resolveBlockTag(tag))?.tx_count ?? 0),
    eth_getBlockTransactionCountByHash: ([h]) => qty(chain.store.get('SELECT tx_count FROM blocks WHERE hash = ?', lower(hash32(h)))?.tx_count ?? 0),
    eth_getTransactionByBlockNumberAndIndex: ([tag, i]) => {
      const row = chain.store.get('SELECT hash FROM txs WHERE block_number = ? AND tx_index = ?', chain.resolveBlockTag(tag), Number(i));
      return row ? chain.getTransaction(row.hash) : null;
    },
    eth_getTransactionByBlockHashAndIndex: ([h, i]) => {
      const row = chain.store.get('SELECT t.hash FROM txs t JOIN blocks b ON b.number = t.block_number WHERE b.hash = ? AND t.tx_index = ?', lower(hash32(h)), Number(i));
      return row ? chain.getTransaction(row.hash) : null;
    },
    eth_getUncleCountByBlockNumber: () => '0x0',
    eth_getUncleCountByBlockHash: () => '0x0',
    eth_getLogs: ([f]) => chain.getLogs(f ?? {}),

    // ---------- Abium: обозреватель ----------
    abium_status: () => chain.stats(),
    abium_recentBlocks: ([limit]) => chain.store.all(
      'SELECT number, hash, timestamp, miner, tx_count, gas_used, gas_limit, base_fee, burnt, rewards, size FROM blocks ORDER BY number DESC LIMIT ?',
      Math.min(100, Math.max(1, Number(limit) || 20)),
    ),
    abium_recentTxs: ([limit]) => chain.store.all(
      `SELECT t.hash, t.block_number, t.tx_index, t.from_addr, t.to_addr, t.contract_addr, t.value, t.status, t.gas_used, t.effective_price, t.method, b.timestamp
       FROM txs t JOIN blocks b ON b.number = t.block_number ORDER BY t.block_number DESC, t.tx_index DESC LIMIT ?`,
      Math.min(100, Math.max(1, Number(limit) || 20)),
    ),
    abium_pendingTxs: () => [...chain.pool.values()].slice(0, 100).map((p) => chain.pendingTxJson(p)),
    abium_blockTxs: ([n]) => chain.store.all(
      `SELECT t.hash, t.block_number, t.tx_index, t.from_addr, t.to_addr, t.contract_addr, t.value, t.status, t.gas_used, t.effective_price, t.method, b.timestamp
       FROM txs t JOIN blocks b ON b.number = t.block_number WHERE t.block_number = ? ORDER BY t.tx_index`, Number(n),
    ),
    abium_addressTxs: ([a, limit, offset]) => {
      const x = lower(addr(a));
      return chain.store.all(
        `SELECT t.hash, t.block_number, t.tx_index, t.from_addr, t.to_addr, t.contract_addr, t.value, t.status, t.gas_used, t.effective_price, t.method, b.timestamp
         FROM txs t JOIN blocks b ON b.number = t.block_number WHERE t.from_addr = ? OR t.to_addr = ? OR t.contract_addr = ?
         ORDER BY t.block_number DESC, t.tx_index DESC LIMIT ? OFFSET ?`, x, x, x, Math.min(100, Number(limit) || 25), Math.max(0, Number(offset) || 0),
      );
    },
    abium_addressInfo: async ([a]) => {
      const x = lower(addr(a));
      const [balance, nonce, code] = await Promise.all([chain.getBalance(x), chain.getNonce(x), chain.getCode(x)]);
      const seen = chain.store.get('SELECT first_block, is_contract, label FROM accounts_seen WHERE address = ?', x);
      const txCount = chain.store.get('SELECT COUNT(*) c FROM txs WHERE from_addr = ? OR to_addr = ? OR contract_addr = ?', x, x, x).c;
      const creator = chain.store.get('SELECT hash, from_addr FROM txs WHERE contract_addr = ?', x);
      return { address: x, balance: balance.toString(), nonce: Number(nonce), isContract: code.length > 0, codeSize: code.length, firstBlock: seen?.first_block ?? null, label: seen?.label ?? null, txCount, creator: creator ?? null };
    },
    abium_topAccounts: () => chain.store.all('SELECT address, label, is_contract FROM accounts_seen ORDER BY first_block LIMIT 200'),
    abium_txChart: ([days]) => {
      const d = Math.min(90, Math.max(1, Number(days) || 14));
      return chain.store.all(`SELECT strftime('%Y-%m-%d', b.timestamp, 'unixepoch') d, COUNT(t.hash) txs, COUNT(DISTINCT b.number) blocks
        FROM blocks b LEFT JOIN txs t ON t.block_number = b.number WHERE b.timestamp >= ? GROUP BY d ORDER BY d`, Math.floor(Date.now() / 1000) - d * 86400);
    },
    abium_setLabel: () => { throw new RpcError(-32601, 'method not allowed'); },
  };

  async function handleOne(req) {
    const id = req?.id ?? null;
    if (!req || req.jsonrpc !== '2.0' || typeof req.method !== 'string') return { jsonrpc: '2.0', id, error: { code: -32600, message: 'invalid request' } };
    const fn = Object.hasOwn(methods, req.method) ? methods[req.method] : null;
    if (!fn) return { jsonrpc: '2.0', id, error: { code: -32601, message: `the method ${req.method} does not exist/is not available` } };
    try {
      const result = await fn(Array.isArray(req.params) ? req.params : []);
      return { jsonrpc: '2.0', id, result: result === undefined ? null : result };
    } catch (e) {
      if (!(e instanceof RpcError)) logger.warn?.(`[rpc] ${req.method}: ${e.stack || e.message}`);
      return { jsonrpc: '2.0', id, error: { code: e.code ?? -32603, message: e instanceof RpcError ? e.message : `internal error: ${e.message}`, ...(e.data ? { data: e.data } : {}) } };
    }
  }

  async function handle(body) {
    let payload;
    try { payload = JSON.parse(body); } catch { return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }; }
    if (Array.isArray(payload)) {
      if (!payload.length || payload.length > MAX_BATCH) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: `batch size must be 1..${MAX_BATCH}` } };
      return Promise.all(payload.map(handleOne));
    }
    return handleOne(payload);
  }

  function listen(port, host) {
    const server = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (req.method === 'GET' && (req.url === '/health' || req.url === '/')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, chainId: chain.config.chainId, height: Number(chain.head.header.number) }));
      }
      if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { res.writeHead(413); res.end(); req.destroy(); } else chunks.push(c); });
      req.on('end', async () => {
        if (res.writableEnded) return;
        const out = await handle(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out, (k, v) => (typeof v === 'bigint' ? `0x${v.toString(16)}` : v)));
      });
    });
    return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
  }

  return { handle, handleOne, listen, methods };
}
