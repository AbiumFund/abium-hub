import { createApp } from './app.js';

const { app, ctx } = createApp();
const { config, logger } = ctx;

// ABM Reward: проверка раз в 5 минут; раздача проходит один раз в понедельник 12:00 МСК.
const rewardTick = () => { try { ctx.weeklyReward.tick(); } catch (e) { logger.error?.(`[ABM Reward] ${e.message}`); } };
setInterval(rewardTick, 5 * 60 * 1000).unref();
setTimeout(rewardTick, 10_000).unref();

// Покупка ABM: раз в минуту закрываем истёкшие счета и перепроверяем оплаты, ждущие подтверждений сети.
let exBusy = false;
setInterval(async () => {
  if (exBusy) return; exBusy = true;
  try { await ctx.exchange.tick(); } catch (e) { logger.warn?.(`[exchange] ${e.message}`); } finally { exBusy = false; }
}, 60_000).unref();

if (ctx.chain.native) {
  let busy = false;
  setInterval(async () => {
    if (busy) return; busy = true;
    try { await ctx.chain.sync(ctx); } catch (e) { logger.warn?.(`[abium] синхронизация: ${e.message}`); } finally { busy = false; }
  }, 4000);
}

// Telegram-бот (DEV-31): включается, когда на сервере задан TELEGRAM_BOT_TOKEN (abium-telegram-setup)
if (ctx.telegram.enabled) ctx.telegram.start();

const server = app.listen(config.port, config.host, () => {
  logger.info(`Abium Hub: ${config.siteUrl} (слушает ${config.host}:${config.port}, ${config.production ? 'production' : 'development'})`);
  const ci = ctx.chain.publicInfo();
  logger.info(`Блокчейн: ${!ctx.chain.enabled ? 'не подключён (CHAIN_MODE=off) — работает внутренний баланс ABM'
    : ci.mode === 'abium' ? `сеть Abium, chainId ${ci.chainId}, RPC ${config.chain.abiumRpcUrl}`
      : `EVM chainId ${config.chain.chainId}, ABM ${config.chain.tokenAddress}`}`);
});

const shutdown = () => {
  ctx.telegram.stop();
  server.close(() => { ctx.db.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 5000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
