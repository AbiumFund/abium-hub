import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { startApp, registerUser } from './helpers.js';

// Персональный QR: телефон без входа на сайт привязывает кошелёк к аккаунту владельца QR.
test('привязка кошелька по персональному QR без входа', async () => {
  const t = await startApp();
  try {
    const owner = t.agent();
    await registerUser(owner, 'qrowner');
    const qr = await owner.get('/me/wallet/link-qr.svg');
    assert.equal(qr.status, 200);
    assert.match(qr.text, /<svg/);
    const u = t.ctx.users.byName('qrowner');
    const token = t.ctx.wallet.issueLinkToken(u);

    const phone = t.agent(); // не вошёл на сайт
    const page = await phone.get(`/w/${token}`);
    assert.equal(page.status, 200);
    assert.match(page.text, /@qrowner/);
    const w = ethers.Wallet.createRandom();
    const ch = (await phone.postJson(`/w/${token}/challenge`, { address: w.address })).json();
    const bad = await phone.postJson(`/w/${token}/link`, { nonce: ch.nonce, signature: await ethers.Wallet.createRandom().signMessage(ch.message) });
    assert.equal(bad.status, 400);
    const ch2 = (await phone.postJson(`/w/${token}/challenge`, { address: w.address })).json();
    const ok = await phone.postJson(`/w/${token}/link`, { nonce: ch2.nonce, signature: await w.signMessage(ch2.message) });
    assert.equal(ok.status, 200);
    assert.equal(t.ctx.users.byId(u.id).wallet_address, w.address);
    // код одноразовый
    const again = await phone.postJson(`/w/${token}/challenge`, { address: ethers.Wallet.createRandom().address });
    assert.ok(again.status >= 400);
    assert.match((await phone.get(`/w/${token}`)).text, /устарел|уже привязан/);
    // владелец видит привязку на компьютере
    assert.equal((await owner.get('/me/wallet/status')).json().address, w.address);
    // мусорный код
    assert.match((await phone.get('/w/abcdefghijklmnopqrstuvwxyz')).text, /устарел/);
  } finally { await t.close(); }
});
