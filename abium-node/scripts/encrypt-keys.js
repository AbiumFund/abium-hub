// Шифрует открытые ключи data/keys/*.key в data/keys/keystore.json.
// Пароль: ABIUM_KEY_PASSPHRASE_FILE (файл) или ABIUM_KEY_PASSPHRASE. Ключи и пароль не выводятся.
// После проверки (расшифровка и сверка адресов) с флагом --delete-plain удаляет открытые файлы.
// Использование: ABIUM_KEY_PASSPHRASE_FILE=/etc/abium/keypass npm run keys:encrypt -- [--delete-plain]
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { KEY_NAMES, addressOf } from '../src/keys.js';
import { writeKeystore, readKeystore, readPassphrase, hasKeystore } from '../src/keystore.js';
import { hexToBytes } from '@ethereumjs/util';

const { dataDir } = loadConfig();
const pass = readPassphrase();
if (!pass) { console.error('Нет пароля: задайте ABIUM_KEY_PASSPHRASE_FILE'); process.exit(1); }
const plain = (n) => path.join(dataDir, 'keys', `${n}.key`);
const del = process.argv.includes('--delete-plain');

if (!hasKeystore(dataDir)) {
  const hex = {};
  for (const n of KEY_NAMES) {
    if (!fs.existsSync(plain(n))) { console.error(`Нет ключа ${n}.key`); process.exit(1); }
    hex[n] = fs.readFileSync(plain(n), 'utf8').trim();
  }
  writeKeystore(dataDir, hex, pass);
  console.log('Хранилище keystore.json создано');
}
// Проверка: расшифровывается тем же паролем, адреса совпадают с addresses.json и открытыми файлами
const dec = readKeystore(dataDir, pass);
const addrs = JSON.parse(fs.readFileSync(path.join(dataDir, 'addresses.json'), 'utf8'));
for (const n of KEY_NAMES) {
  const a = addressOf(hexToBytes(dec[n])).toLowerCase();
  if (a !== addrs[n]) { console.error(`Проверка не пройдена: ${n}`); process.exit(1); }
  if (fs.existsSync(plain(n)) && fs.readFileSync(plain(n), 'utf8').trim().replace(/^0x/, '') !== dec[n].replace(/^0x/, '')) { console.error(`Не совпадает с открытым файлом: ${n}`); process.exit(1); }
}
console.log(`Проверено: ${KEY_NAMES.length} ключей расшифровываются, адреса совпадают`);
if (del) {
  for (const n of KEY_NAMES) if (fs.existsSync(plain(n))) { fs.writeFileSync(plain(n), '0'.repeat(66)); fs.unlinkSync(plain(n)); }
  console.log('Открытые файлы ключей удалены');
}
