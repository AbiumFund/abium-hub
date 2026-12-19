// Сеть Abium (родная монета ABM, EVM): выплаты через AbiumVault, зачисление пополнений, данные для обозревателя.
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { readKey } from '../../../abium-node/src/keystore.js';

const SCALE = 10n ** 10n; // внутренний ABM — 8 знаков, в сети — 18
export const toWei = (units) => BigInt(units) * SCALE;
export const fromWei = (wei) => Number(BigInt(wei) / SCALE);

export function createAbiumChain(cfg, logger = console) {
  const dir = cfg.abiumDir;
  const dep = JSON.parse(fs.readFileSync(path.join(dir, 'deployments.json'), 'utf8'));
  const addrs = JSON.parse(fs.readFileSync(path.join(dir, 'addresses.json'), 'utf8'));
  const provider = new ethers.JsonRpcProvider(cfg.abiumRpcUrl, dep.chainId, { staticNetwork: true, pollingInterval: 1000 });
  // Ключ оператора выплат: из зашифрованного хранилища ноды (в разработке — из открытого файла)
  const opKey = readKey(dir, 'operator');
  const operator = new ethers.NonceManager(new ethers.Wallet(opKey, provider));
  const vault = new ethers.Contract(dep.contracts.vault.address, dep.contracts.vault.abi, operator);
  const rpc = (m, p = []) => provider.send(m, p);
  const labels = {
    ...Object.fromEntries(Object.entries(dep.contracts).map(([, c]) => [c.address.toLowerCase(), c.label])),
    [addrs.validator]: 'Валидатор Abium', [addrs.treasury]: 'Казна Abium', [addrs.operator]: 'Оператор выплат Abium Hub',
    [addrs.ecosystem]: 'Экосистема и гранты', [addrs.reserve]: 'Резерв и ликвидность', [addrs.team]: 'Команда (получатель вестинга)',
  };
  const t = (p, ms = 6000) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error('Нода Abium не отвечает')), ms))]);

  return {
    enabled: true, native: true, canSignClaims: true, rpc, provider, labels, deployments: dep,
    publicInfo: () => ({ mode: 'abium', chainId: dep.chainId, chainName: 'Abium Network', explorerUrl: '/network', tokenAddress: '', rewardsAddress: dep.contracts.vault.address, vaultAddress: dep.contracts.vault.address, wabmAddress: dep.contracts.wabm.address, decimals: 18, symbol: 'ABM', native: true }),
    async balanceOf(address) { return fromWei(await t(provider.getBalance(address))); },
    async tokenStats() {
      try { const s = await t(rpc('abium_status')); return { supply: fromWei(s.totalSupply), cap: fromWei(s.totalSupply), height: s.height }; } catch { return null; }
    },
    async signClaim() { return null; },
    async isClaimed(id) { return t(vault.paid(BigInt(id))); },
    /** Выплата по одобренной заявке: ABM уходят из AbiumVault на кошелёк участника, газ платит оператор. */
    async payout({ to, amount, id }) {
      const tx = await t(vault.payout(to, toWei(amount), BigInt(id)), 15000);
      return tx.hash;
    },
    /** Фоновая синхронизация: подтверждение выплат и зачисление пополнений. */
    async sync({ db, ledger, notifications, audit }) {
      db.exec('CREATE TABLE IF NOT EXISTS chain_sync (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
      for (const w of db.all("SELECT * FROM withdrawals WHERE status = 'approved' AND tx_hash IS NOT NULL")) {
        const rc = await t(provider.getTransactionReceipt(w.tx_hash)).catch(() => null);
        if (!rc) continue;
        if (rc.status === 1) {
          db.run("UPDATE withdrawals SET status = 'claimed' WHERE id = ? AND status = 'approved'", w.id);
          notifications.push(w.user_id, { kind: 'withdrawal', actorId: null, text: `Вывод ${(w.amount / 1e8).toLocaleString('ru-RU')} ABM зачислен в сети Abium (блок #${rc.blockNumber}).` });
        } else {
          db.tx(() => {
            db.run("UPDATE withdrawals SET status = 'rejected', admin_note = 'Транзакция в сети не прошла — сумма возвращена' WHERE id = ?", w.id);
            ledger.apply(w.user_id, w.amount, 'withdraw_refund', { ref: `withdrawal:${w.id}`, idemKey: `withdraw:refund:${w.id}` });
          });
        }
      }
      const head = await t(provider.getBlockNumber());
      const from = Number(db.get("SELECT v FROM chain_sync WHERE k = 'deposits_block'")?.v ?? dep.contracts.vault.block) + 1;
      if (from > head) return;
      const to = Math.min(head, from + 5000);
      const ev = vault.interface.getEvent('Deposited');
      const logs = await t(provider.getLogs({ address: dep.contracts.vault.address, topics: [ev.topicHash], fromBlock: from, toBlock: to }));
      for (const l of logs) {
        const { args } = vault.interface.parseLog(l);
        const uid = Number(args.accountId);
        const amount = fromWei(args.amount);
        const u = db.get('SELECT id FROM users WHERE id = ?', uid);
        if (!u || amount <= 0) { logger.warn?.(`[abium] пополнение для неизвестного аккаунта ${uid}: ${l.transactionHash}`); continue; }
        const r = ledger.apply(uid, amount, 'chain_deposit', { ref: `tx:${l.transactionHash}`, idemKey: `deposit:${l.transactionHash}:${l.index}`, memo: args.from });
        if (r !== null) {
          notifications.push(uid, { kind: 'withdrawal', actorId: null, text: `Пополнение из сети Abium: +${(amount / 1e8).toLocaleString('ru-RU')} ABM зачислено на баланс.` });
          audit.log('abm.chain_deposit', { actorId: uid, targetType: 'user', targetId: uid, meta: { amount, tx: l.transactionHash, from: args.from } });
        }
      }
      db.run("INSERT OR REPLACE INTO chain_sync(k, v) VALUES ('deposits_block', ?)", String(to));
    },
  };
}
