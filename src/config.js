import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Читает .env (KEY=VALUE) без внешних зависимостей. Переменные окружения важнее файла. */
function loadDotenv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let value = m[2];
    if (/^".*"$/.test(value) || /^'.*'$/.test(value)) value = value.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

/**
 * Секрет приложения. В production обязателен (APP_SECRET, ≥ 32 символа).
 * В разработке генерируется один раз и хранится в data/.secret, чтобы сессии
 * переживали перезапуск.
 */
function resolveSecret(env, dataDir) {
  if (env.APP_SECRET) {
    if (env.APP_SECRET.length < 32) throw new Error('APP_SECRET должен быть не короче 32 символов');
    return env.APP_SECRET;
  }
  if (env.NODE_ENV === 'production') throw new Error('В production нужно задать APP_SECRET');
  const file = path.join(dataDir, '.secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  fs.mkdirSync(dataDir, { recursive: true });
  const secret = crypto.randomBytes(48).toString('base64url');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

export function loadConfig(overrides = {}) {
  loadDotenv(path.join(ROOT, '.env'));
  const env = { ...process.env, ...overrides };
  const production = env.NODE_ENV === 'production';
  const dataDir = path.resolve(ROOT, env.DATA_DIR ?? 'data');
  const bool = (v, d) => (v === undefined ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));

  return {
    production,
    port: Number(env.PORT ?? 3100),
    host: env.HOST ?? '127.0.0.1',
    originSuffixes: String(env.ALLOWED_ORIGIN_SUFFIXES ?? '').split(',').map((s) => s.trim()).filter((s) => s.startsWith('.')),
    siteUrl: (env.SITE_URL ?? `http://localhost:${env.PORT ?? 3100}`).replace(/\/$/, ''),
    dataDir,
    dbPath: env.DB_PATH === ':memory:' ? ':memory:' : path.resolve(dataDir, env.DB_PATH ?? 'abium.db'),
    secret: resolveSecret(env, dataDir),
    trustProxy: env.TRUST_PROXY ?? (production ? '1' : 'loopback'),
    /** Cookie с флагом Secure и префиксом __Host- (нужен HTTPS). */
    secureCookies: bool(env.SECURE_COOKIES, production),
    requireEmailVerification: bool(env.REQUIRE_EMAIL_VERIFICATION, false),
    adminRequire2fa: bool(env.ADMIN_REQUIRE_2FA, false),
    disableRateLimit: bool(env.DISABLE_RATE_LIMIT, false),
    mail: {
      outboxDir: path.join(dataDir, 'outbox'),
      from: env.MAIL_FROM ?? 'Abium Hub <no-reply@abium.local>',
      // Настоящая отправка (DEV-24): SMTP_HOST, SMTP_PORT (465 — TLS сразу, 587 — STARTTLS), SMTP_USER, SMTP_PASS
      smtp: env.SMTP_HOST ? {
        host: env.SMTP_HOST,
        port: Number(env.SMTP_PORT ?? 465),
        secure: env.SMTP_SECURE ? bool(env.SMTP_SECURE, true) : Number(env.SMTP_PORT ?? 465) === 465,
        user: env.SMTP_USER ?? '',
        pass: env.SMTP_PASS ?? '',
        insecure: bool(env.SMTP_INSECURE, false),
      } : null,
    },
    // Telegram-бот (DEV-31): токен ставится на сервере командой abium-telegram-setup, в git и чат не попадает
    telegram: { token: env.TELEGRAM_BOT_TOKEN ?? '' },
    // Покупка ABM: публичные узлы для проверки оплат и источник курсов (можно заменить своими)
    exchange: {
      ethRpc: env.EXCHANGE_ETH_RPC ?? '',
      solRpc: env.EXCHANGE_SOL_RPC ?? '',
      btcApi: env.EXCHANGE_BTC_API ?? '',
      ratesUrl: env.EXCHANGE_RATES_URL ?? '',
    },
    chain: {
      /** evm — токен ABM (ERC-20) в EVM-сети; off — только внутренний баланс. */
      mode: env.CHAIN_MODE ?? (env.DB_PATH !== ':memory:' && fs.existsSync(path.join(ROOT, 'abium-node/data/deployments.json')) ? 'abium' : 'off'),
      abiumDir: path.resolve(ROOT, env.ABIUM_DIR ?? 'abium-node/data'),
      abiumRpcUrl: env.ABIUM_RPC_URL ?? 'http://127.0.0.1:8545',
      rpcUrl: env.EVM_RPC_URL ?? '',
      chainId: Number(env.EVM_CHAIN_ID ?? 31337),
      chainName: env.EVM_CHAIN_NAME ?? 'Local',
      explorerUrl: (env.EVM_EXPLORER_URL ?? '').replace(/\/$/, ''),
      tokenAddress: env.ABM_TOKEN_ADDRESS ?? '',
      rewardsAddress: env.ABM_REWARDS_ADDRESS ?? '',
      /** Ключ подписанта ваучеров на вывод (роль SIGNER_ROLE в ABMRewards). Никогда не коммитить. */
      signerKey: env.ABM_SIGNER_PRIVATE_KEY ?? '',
      /** Нативная сеть Abium (нода abium-node на Node.js + EthereumJS). Только чтение статуса. */
      nativeRpcUrl: env.ABIUM_NODE_RPC_URL ?? '',
      nativeCookieFile: env.ABIUM_NODE_COOKIE_FILE ?? '',
    },
  };
}
