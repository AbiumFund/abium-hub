// Деплой контрактов в сеть Abium (идемпотентно: уже развёрнутое не трогается).
// Ключи читаются из data/keys и не выводятся. Результат — data/deployments.json (адреса и ABI для сайта).
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { loadConfig } from '../src/config.js';
import { loadKeys } from '../src/keys.js';

const cfg = loadConfig();
const ART = path.resolve(cfg.root, '../archive/contracts/artifacts/contracts');
const OUT = path.join(cfg.dataDir, 'deployments.json');
const keys = loadKeys(cfg.dataDir);
const hex = (k) => `0x${Buffer.from(k).toString('hex')}`;
const provider = new ethers.JsonRpcProvider(process.env.ABIUM_RPC_URL ?? `http://${cfg.host}:${cfg.port}`, cfg.chainId, { staticNetwork: true, pollingInterval: 500 });
const treasury = new ethers.NonceManager(new ethers.Wallet(hex(keys.treasury), provider));
const addr = (k) => new ethers.Wallet(hex(k)).address;
const E = (n) => ethers.parseEther(String(n));

const out = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { chainId: cfg.chainId, contracts: {} };
const save = () => fs.writeFileSync(OUT, `${JSON.stringify(out, null, 2)}\n`);
const FILE = { AbiumMulticall: 'Multicall' };
const artifact = (name) => JSON.parse(fs.readFileSync(path.join(ART, `${FILE[name] ?? name}.sol`, `${name}.json`), 'utf8'));

async function deploy(key, name, args, label) {
  const existing = out.contracts[key];
  if (existing && (await provider.getCode(existing.address)) !== '0x') { console.log(`  ✓ ${label}: ${existing.address} (уже развёрнут)`); return existing; }
  const a = artifact(name);
  const f = new ethers.ContractFactory(a.abi, a.bytecode, treasury);
  const c = await f.deploy(...args);
  const rc = await c.deploymentTransaction().wait();
  out.contracts[key] = { name, label, address: await c.getAddress(), txHash: rc.hash, block: rc.blockNumber, abi: a.abi };
  save();
  console.log(`  + ${label}: ${out.contracts[key].address} (блок ${rc.blockNumber})`);
  return out.contracts[key];
}

async function fund(key, to, amount, label) {
  out.funded ??= {};
  if (out.funded[key]) { console.log(`  ✓ ${label}: уже переведено`); return; }
  const tx = await treasury.sendTransaction({ to, value: amount });
  const rc = await tx.wait();
  out.funded[key] = { to, amount: amount.toString(), txHash: rc.hash };
  save();
  console.log(`  + ${label}: ${ethers.formatEther(amount)} ABM → ${to}`);
}

const net = await provider.getNetwork();
if (Number(net.chainId) !== cfg.chainId) throw new Error(`Не та сеть: chainId ${net.chainId}`);
console.log(`Сеть Abium, chainId ${net.chainId}, блок #${await provider.getBlockNumber()}`);
const genesis = JSON.parse(fs.readFileSync(path.join(cfg.dataDir, 'genesis.json'), 'utf8'));
const operator = addr(keys.operator);
const team = addr(keys.team);
const year = 365 * 24 * 3600;

const vault = await deploy('vault', 'AbiumVault', [addr(keys.treasury), operator, E(100_000), E(500_000), E(1)], 'AbiumVault — пул наград и мост с сайтом');
const vesting = await deploy('vesting', 'AbiumVesting', [team, genesis.timestamp, 4 * year, year], 'AbiumVesting — доля команды, 4 года');
await deploy('wabm', 'WABM', [], 'WABM — обёрнутый ABM (ERC-20)');
await deploy('multicall', 'AbiumMulticall', [], 'AbiumMulticall');
await fund('vesting', vesting.address, E(3_150_000), 'Доля команды в вестинг (15%)');
await fund('operator', operator, E(1_000), 'Газ для оператора выплат');
// Остаток казны (≈ 40% эмиссии) — в пул наград; 100 ABM остаются казне на газ для административных действий.
if (!out.funded?.vault) {
  const left = (await provider.getBalance(addr(keys.treasury))) - E(100);
  await fund('vault', vault.address, left, 'Пул наград сообщества (≈40%)');
} else console.log('  ✓ Пул наград: уже переведено');
out.operator = operator; out.team = team; out.updatedAt = new Date().toISOString();
save();
console.log('Готово:', OUT);
provider.destroy();
