import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { network } from 'hardhat';

const { ethers } = await network.create();
const E = (n) => ethers.parseEther(String(n));

async function deploy() {
  const [admin, operator, user, other] = await ethers.getSigners();
  const vault = await ethers.deployContract('AbiumVault', [admin.address, operator.address, E(100), E(500), E(1)]);
  await admin.sendTransaction({ to: await vault.getAddress(), value: E(1000) });
  return { vault, admin, operator, user, other };
}

describe('AbiumVault', () => {
  it('выплата по заявке: один раз, только оператор', async () => {
    const { vault, operator, user, other } = await deploy();
    const before = await ethers.provider.getBalance(user.address);
    await (await vault.connect(operator).payout(user.address, E(25), 7)).wait();
    assert.equal(await ethers.provider.getBalance(user.address), before + E(25));
    assert.equal(await vault.paid(7), true);
    await assert.rejects(vault.connect(operator).payout(user.address, E(25), 7), /AlreadyPaid/);
    await assert.rejects(vault.connect(other).payout(other.address, E(1), 8), /AccessControlUnauthorizedAccount/);
    assert.equal(await vault.totalPaid(), E(25));
  });

  it('лимиты: на одну выплату и в сутки', async () => {
    const { vault, operator, user } = await deploy();
    await assert.rejects(vault.connect(operator).payout(user.address, E(101), 1), /OverPayoutLimit/);
    for (let i = 0; i < 5; i++) await (await vault.connect(operator).payout(user.address, E(100), 100 + i)).wait();
    await assert.rejects(vault.connect(operator).payout(user.address, E(1), 200), /OverDailyLimit/);
  });

  it('пополнение аккаунта сайта: событие Deposited, минимальная сумма', async () => {
    const { vault, user } = await deploy();
    await assert.rejects(vault.connect(user).deposit(5, { value: E(0.5) }), /DepositTooSmall/);
    await assert.rejects(vault.connect(user).deposit(0, { value: E(2) }), /BadAccount/);
    const tx = await vault.connect(user).deposit(42, { value: E(3) });
    const rc = await tx.wait();
    const ev = rc.logs.map((l) => vault.interface.parseLog(l)).find((e) => e?.name === 'Deposited');
    assert.equal(ev.args.accountId, 42n); assert.equal(ev.args.amount, E(3)); assert.equal(ev.args.from, user.address);
  });

  it('пауза останавливает выплаты и пополнения', async () => {
    const { vault, admin, operator, user } = await deploy();
    await (await vault.connect(admin).pause()).wait();
    await assert.rejects(vault.connect(operator).payout(user.address, E(1), 1), /EnforcedPause/);
    await assert.rejects(vault.connect(user).deposit(1, { value: E(2) }), /EnforcedPause/);
    await (await vault.connect(admin).unpause()).wait();
    await (await vault.connect(operator).payout(user.address, E(1), 1)).wait();
  });
});

describe('WABM', () => {
  it('обёртка 1:1 и обратно', async () => {
    const [u] = await ethers.getSigners();
    const w = await ethers.deployContract('WABM');
    await (await w.deposit({ value: E(5) })).wait();
    assert.equal(await w.balanceOf(u.address), E(5));
    await (await u.sendTransaction({ to: await w.getAddress(), value: E(1) })).wait();
    assert.equal(await w.totalSupply(), E(6));
    await (await w.withdraw(E(6))).wait();
    assert.equal(await w.totalSupply(), 0n);
    assert.equal(await w.symbol(), 'WABM'); assert.equal(await w.decimals(), 18n);
  });
});

describe('AbiumVesting', () => {
  it('до конца cliff ничего, затем линейно', async () => {
    const [funder, team] = await ethers.getSigners();
    const now = (await ethers.provider.getBlock('latest')).timestamp;
    const year = 365 * 24 * 3600;
    const v = await ethers.deployContract('AbiumVesting', [team.address, now, 4 * year, year]);
    await (await funder.sendTransaction({ to: await v.getAddress(), value: E(400) })).wait();
    assert.equal(await v['releasable()'](), 0n);
    assert.equal(await v['vestedAmount(uint64)'](now + 2 * year), E(200));
    assert.equal(await v['vestedAmount(uint64)'](now + year - 10), 0n);
  });
});

describe('AbiumMulticall', () => {
  it('агрегирует вызовы', async () => {
    const [u] = await ethers.getSigners();
    const m = await ethers.deployContract('AbiumMulticall');
    const data = m.interface.encodeFunctionData('getBalance', [u.address]);
    const [, results] = await m.aggregate([{ target: await m.getAddress(), allowFailure: false, callData: data }]);
    assert.equal(results[0].success, true);
  });
});
