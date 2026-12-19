// Запуск ноды Abium: ключи → генезис → цепь → JSON-RPC → производство блоков.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, genesisFor } from './config.js';
import { loadKeys, addressOf } from './keys.js';
import { openStore } from './store.js';
import { createChain } from './chain.js';
import { createRpc } from './rpc.js';

export async function startNode(overrides = {}, { logger = console, produce = true, listen = true } = {}) {
  const config = { ...loadConfig(), ...overrides };
  fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  const keys = loadKeys(config.dataDir);
  const addrs = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, addressOf(v).toLowerCase()]));
  const genesisFile = path.join(config.dataDir, 'genesis.json');
  if (!fs.existsSync(genesisFile)) fs.writeFileSync(genesisFile, `${JSON.stringify({ chainId: config.chainId, ...genesisFor(addrs) }, null, 2)}\n`);
  config.genesis = JSON.parse(fs.readFileSync(genesisFile, 'utf8'));
  fs.writeFileSync(path.join(config.dataDir, 'addresses.json'), `${JSON.stringify(addrs, null, 2)}\n`);

  const store = openStore(config.dataDir);
  const chain = await createChain({ store, config, keys, logger });
  const rpc = createRpc(chain, { logger });
  const server = listen ? await rpc.listen(config.port, config.host) : null;
  if (produce) chain.startProducing();
  logger.info?.(`[abium] ${config.chainName} · chainId ${config.chainId} · блок #${chain.head.header.number} · RPC http://${config.host}:${config.port} · валидатор ${chain.validator}`);

  const stop = async () => {
    chain.stopProducing();
    if (server) await new Promise((r) => server.close(r));
    store.close();
  };
  return { config, chain, rpc, server, store, keys, addrs, stop };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const node = await startNode();
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return; stopping = true;
    console.info('[abium] остановка…');
    await node.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
