// Перевод родных ABM с адреса проекта (ключ из зашифрованного хранилища). Запускает человек вручную.
// Использование (на сервере, от root):
//   ABIUM_KEY_PASSPHRASE_FILE=/etc/abium/keypass node scripts/transfer.js <ecosystem|reserve|treasury|team> <адрес 0x…> <сумма ABM>
// Перед отправкой показывает балансы и просит ввести «да».
import readline from 'node:readline/promises';
import { ethers } from 'ethers';
import { loadConfig } from '../src/config.js';
import { readKeystore, readPassphrase } from '../src/keystore.js';

const [from, to, amount] = process.argv.slice(2);
const FROM = ['ecosystem', 'reserve', 'treasury', 'team'];
if (!FROM.includes(from) || !ethers.isAddress(to ?? '') || !/^\d+(\.\d{1,18})?$/.test(amount ?? '')) {
  console.error(`Использование: node scripts/transfer.js <${FROM.join('|')}> <адрес 0x…> <сумма ABM>`); process.exit(1);
}
const cfg = loadConfig();
const provider = new ethers.JsonRpcProvider(`http://127.0.0.1:${cfg.port}`, cfg.chainId, { staticNetwork: true });
const wallet = new ethers.Wallet(readKeystore(cfg.dataDir, readPassphrase(), [from])[from], provider);
const value = ethers.parseEther(amount);
const [bal, balTo] = await Promise.all([provider.getBalance(wallet.address), provider.getBalance(to)]);
console.log(`Откуда: ${from} ${wallet.address} — баланс ${ethers.formatEther(bal)} ABM`);
console.log(`Куда:   ${ethers.getAddress(to)} — баланс ${ethers.formatEther(balTo)} ABM`);
console.log(`Сумма:  ${amount} ABM (сеть chainId ${cfg.chainId})`);
if (bal < value) { console.error('Недостаточно ABM на адресе-отправителе'); process.exit(1); }
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const answer = (await rl.question('Отправить? Введите «да»: ')).trim().toLowerCase();
rl.close();
if (answer !== 'да') { console.log('Отменено'); process.exit(0); }
const tx = await wallet.sendTransaction({ to, value });
console.log(`Отправлено, транзакция ${tx.hash}. Жду блок…`);
const rc = await tx.wait(1, 60_000);
console.log(rc?.status === 1 ? `Готово: блок #${rc.blockNumber}. Новый баланс получателя: ${ethers.formatEther(await provider.getBalance(to))} ABM` : 'Транзакция не прошла');
