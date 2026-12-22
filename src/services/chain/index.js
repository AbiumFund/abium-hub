import fs from 'node:fs';
import { ethers } from 'ethers';

/**
 * Связь с блокчейном.
 *
 * Сейчас токен ABM живёт как ERC-20 (контракты в /archive/contracts, decimals = 8 — как в нативной сети Abium,
 * чтобы будущий мост был 1:1). Нативная сеть Abium (abium-node) пока в разработке — для неё реализовано
 * только чтение статуса (страница «Сеть»). Когда её RPC стабилизируется, достаточно добавить сюда
 * адаптер с тем же интерфейсом: balanceOf / signClaim / verifyClaimTx / info.
 */

const ERC20_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function cap() view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
];
const REWARDS_ABI = [
  'function claimed(uint256) view returns (bool)',
  'event Claimed(address indexed to, uint256 amount, uint256 indexed nonce)',
];

export const CLAIM_TYPES = {
  Claim: [
    { name: 'to', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};

export function createChain(cfg, logger = console) {
  const enabled = cfg.mode === 'evm' && !!cfg.rpcUrl && ethers.isAddress(cfg.tokenAddress);
  const provider = enabled ? new ethers.JsonRpcProvider(cfg.rpcUrl, cfg.chainId, { staticNetwork: true }) : null;
  const token = enabled ? new ethers.Contract(cfg.tokenAddress, ERC20_ABI, provider) : null;
  const hasRewards = enabled && ethers.isAddress(cfg.rewardsAddress);
  const rewards = hasRewards ? new ethers.Contract(cfg.rewardsAddress, REWARDS_ABI, provider) : null;
  const signer = hasRewards && /^0x[0-9a-fA-F]{64}$/.test(cfg.signerKey) ? new ethers.Wallet(cfg.signerKey) : null;

  const domain = () => ({ name: 'ABMRewards', version: '1', chainId: cfg.chainId, verifyingContract: cfg.rewardsAddress });

  async function withTimeout(p, ms = 6000) {
    return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('RPC timeout')), ms))]);
  }

  return {
    enabled,
    canSignClaims: !!signer,
    publicInfo: () => ({
      mode: enabled ? 'evm' : 'off', chainId: cfg.chainId, chainName: cfg.chainName, explorerUrl: cfg.explorerUrl,
      tokenAddress: enabled ? cfg.tokenAddress : '', rewardsAddress: hasRewards ? cfg.rewardsAddress : '', decimals: 8, symbol: 'ABM',
    }),
    /** Баланс ABM на адресе, в базовых единицах (10^-8). */
    async balanceOf(address) {
      if (!enabled) return null;
      const v = await withTimeout(token.balanceOf(address));
      return Number(v > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : v);
    },
    async tokenStats() {
      if (!enabled) return null;
      try {
        const [supply, cap] = await withTimeout(Promise.all([token.totalSupply(), token.cap()]));
        return { supply: Number(supply), cap: Number(cap) };
      } catch (e) { logger.warn?.(`[chain] tokenStats: ${e.message}`); return null; }
    },
    /** Подпись ваучера EIP-712: пользователь сам отправляет его в контракт ABMRewards и получает ABM. */
    async signClaim({ to, amount, nonce, deadline }) {
      if (!signer) return null;
      return signer.signTypedData(domain(), CLAIM_TYPES, { to, amount: BigInt(amount), nonce: BigInt(nonce), deadline: BigInt(deadline) });
    },
    async isClaimed(nonce) {
      if (!rewards) return false;
      return withTimeout(rewards.claimed(BigInt(nonce)));
    },
    domain,
  };
}

/** Нативная нода Abium (Go, regtest/testnet): GET /status. Cookie-авторизация для защищённых методов. */
export function createNativeNode(cfg) {
  const url = cfg.nativeRpcUrl?.replace(/\/$/, '');
  const cookie = () => {
    try { return cfg.nativeCookieFile ? fs.readFileSync(cfg.nativeCookieFile, 'utf8').trim() : ''; } catch { return ''; }
  };
  return {
    enabled: !!url,
    async status() {
      if (!url) return null;
      try {
        const r = await fetch(`${url}/status`, { signal: AbortSignal.timeout(4000), headers: cookie() ? { Authorization: `Bearer ${cookie()}` } : {} });
        if (!r.ok) return { online: false, error: `HTTP ${r.status}` };
        return { online: true, ...(await r.json()) };
      } catch (e) { return { online: false, error: e.message }; }
    },
  };
}
