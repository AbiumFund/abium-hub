// Параметры сети Abium. Переопределяются переменными окружения.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEI = 10n ** 18n;

export function loadConfig(env = process.env) {
  const dataDir = path.resolve(ROOT, env.ABIUM_DATA_DIR ?? 'data');
  return {
    root: ROOT,
    dataDir,
    chainId: Number(env.ABIUM_CHAIN_ID ?? 7177),
    chainName: env.ABIUM_CHAIN_NAME ?? 'Abium Network',
    host: env.ABIUM_RPC_HOST ?? '127.0.0.1',
    port: Number(env.ABIUM_RPC_PORT ?? 8545),
    /** Время блока при наличии транзакций и интервал пустых блоков (секунды). */
    blockTime: Number(env.ABIUM_BLOCK_TIME ?? 2),
    emptyBlockInterval: Number(env.ABIUM_EMPTY_BLOCK_INTERVAL ?? 5),
    gasLimit: Number(env.ABIUM_GAS_LIMIT ?? 30_000_000),
  };
}

/** Генезис: фиксированная эмиссия 21 000 000 ABM, распределение — как на странице токена. */
export function genesisFor(addrs, timestamp = Math.floor(Date.now() / 1000)) {
  const abm = (n) => (BigInt(n) * WEI).toString();
  return {
    timestamp,
    extraData: 'Abium Network genesis',
    alloc: {
      // 40% наград сообщества + 15% команды: после деплоя уходят в контракты AbiumVault и вестинга
      [addrs.treasury]: { balance: abm(8_400_000 + 3_150_000), label: 'Казна Abium (деплой контрактов)' },
      [addrs.ecosystem]: { balance: abm(4_200_000), label: 'Экосистема и гранты' },
      [addrs.validator]: { balance: abm(3_150_000), label: 'Валидатор Abium' },
      [addrs.reserve]: { balance: abm(2_100_000), label: 'Резерв и ликвидность' },
    },
  };
}
