import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { network } from 'hardhat';

// DEV-21: ваучеры вывода ABMRewards (EIP-712) — повтор, другая сеть, подмена получателя, срок, лимиты, пауза.
const { ethers } = await network.create();
const E = (n) => ethers.parseUnits(String(n), 8); // у ABM 8 знаков
const TYPES = { Claim: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] };

async function deploy() {
  const [admin, signer, user, attacker] = await ethers.getSigners();
  const token = await ethers.deployContract('ABM', [admin.address]);
  const rewards = await ethers.deployContract('ABMRewards', [await token.getAddress(), admin.address, signer.address, E(100), E(150)]);
  await (await token.connect(admin).mint(await rewards.getAddress(), E(1000))).wait();
  const { chainId } = await ethers.provider.getNetwork();
  const domain = { name: 'ABMRewards', version: '1', chainId, verifyingContract: await rewards.getAddress() };
  const now = BigInt((await ethers.provider.getBlock('latest')).timestamp);
  const sign = (v, d = domain, by = signer) => by.signTypedData(d, TYPES, v);
  return { token, rewards, admin, signer, user, attacker, domain, now, sign };
}

describe('ABMRewards', () => {
  it('ваучер срабатывает один раз (replay запрещён)', async () => {
    const { token, rewards, user, now, sign } = await deploy();
    const v = { to: user.address, amount: E(10), nonce: 1n, deadline: now + 3600n };
    const sig = await sign(v);
    await (await rewards.connect(user).claim(v.to, v.amount, v.nonce, v.deadline, sig)).wait();
    assert.equal(await token.balanceOf(user.address), E(10));
    await assert.rejects(rewards.connect(user).claim(v.to, v.amount, v.nonce, v.deadline, sig), /AlreadyClaimed/);
  });
  it('подмена получателя или суммы ломает подпись', async () => {
    const { rewards, user, attacker, now, sign } = await deploy();
    const v = { to: user.address, amount: E(10), nonce: 2n, deadline: now + 3600n };
    const sig = await sign(v);
    await assert.rejects(rewards.connect(attacker).claim(attacker.address, v.amount, v.nonce, v.deadline, sig), /BadSignature/);
    await assert.rejects(rewards.connect(user).claim(v.to, E(50), v.nonce, v.deadline, sig), /BadSignature/);
  });
  it('подпись для другой сети или другого контракта не принимается', async () => {
    const { rewards, user, domain, now, sign } = await deploy();
    const v = { to: user.address, amount: E(5), nonce: 3n, deadline: now + 3600n };
    const otherChain = await sign(v, { ...domain, chainId: domain.chainId + 1n });
    await assert.rejects(rewards.connect(user).claim(v.to, v.amount, v.nonce, v.deadline, otherChain), /BadSignature/);
    const otherContract = await sign(v, { ...domain, verifyingContract: user.address });
    await assert.rejects(rewards.connect(user).claim(v.to, v.amount, v.nonce, v.deadline, otherContract), /BadSignature/);
  });
  it('подписать может только ключ с ролью SIGNER', async () => {
    const { rewards, user, attacker, domain, now, sign } = await deploy();
    const v = { to: attacker.address, amount: E(5), nonce: 4n, deadline: now + 3600n };
    await assert.rejects(rewards.connect(attacker).claim(v.to, v.amount, v.nonce, v.deadline, await sign(v, domain, attacker)), /BadSignature/);
    assert.ok(user);
  });
  it('просроченный ваучер, лимит на один вывод и в сутки, пауза', async () => {
    const { rewards, admin, user, now, sign } = await deploy();
    const old = { to: user.address, amount: E(1), nonce: 5n, deadline: now - 1n };
    await assert.rejects(rewards.connect(user).claim(old.to, old.amount, old.nonce, old.deadline, await sign(old)), /Expired/);
    const big = { to: user.address, amount: E(101), nonce: 6n, deadline: now + 3600n };
    await assert.rejects(rewards.connect(user).claim(big.to, big.amount, big.nonce, big.deadline, await sign(big)), /OverClaimLimit/);
    const a = { to: user.address, amount: E(100), nonce: 7n, deadline: now + 3600n };
    await (await rewards.connect(user).claim(a.to, a.amount, a.nonce, a.deadline, await sign(a))).wait();
    const b = { to: user.address, amount: E(60), nonce: 8n, deadline: now + 3600n };
    await assert.rejects(rewards.connect(user).claim(b.to, b.amount, b.nonce, b.deadline, await sign(b)), /OverDailyLimit/);
    await (await rewards.connect(admin).pause()).wait();
    const c = { to: user.address, amount: E(1), nonce: 9n, deadline: now + 3600n };
    await assert.rejects(rewards.connect(user).claim(c.to, c.amount, c.nonce, c.deadline, await sign(c)), /EnforcedPause/);
    await assert.rejects(rewards.connect(user).pause(), /AccessControl/);
  });
  it('огромная сумма (переполнение) отклоняется лимитом, а не ломает учёт', async () => {
    const { rewards, user, now, sign } = await deploy();
    const v = { to: user.address, amount: ethers.MaxUint256, nonce: 10n, deadline: now + 3600n };
    await assert.rejects(rewards.connect(user).claim(v.to, v.amount, v.nonce, v.deadline, await sign(v)), /OverClaimLimit/);
  });
});
