// Ключи ноды: в рабочем режиме — зашифрованы в data/keys/keystore.json (см. keystore.js);
// в разработке — открытые data/keys/*.key с правами 0600. В лог никогда не выводятся.
import fs from 'node:fs';
import path from 'node:path';
import { secp256k1 } from 'ethereum-cryptography/secp256k1.js';
import { bytesToHex, hexToBytes, createAddressFromPrivateKey } from '@ethereumjs/util';
import { hasKeystore, readKeystore, readPassphrase } from './keystore.js';

export const KEY_NAMES = ['validator', 'treasury', 'operator', 'ecosystem', 'reserve', 'team'];

export function loadKeys(dataDir, { env = process.env } = {}) {
  const dir = path.join(dataDir, 'keys');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  // Рабочий режим: ключи зашифрованы в keystore.json, пароль — вне каталога данных.
  if (hasKeystore(dataDir)) {
    const hex = readKeystore(dataDir, readPassphrase(env));
    for (const name of KEY_NAMES) if (!hex[name]) throw new Error(`В хранилище нет ключа ${name}`);
    return Object.fromEntries(KEY_NAMES.map((n) => [n, hexToBytes(hex[n])]));
  }
  if (env.ABIUM_REQUIRE_ENCRYPTED_KEYS === '1') throw new Error('Требуются зашифрованные ключи (data/keys/keystore.json). Зашифруйте: npm run keys:encrypt');
  // Разработка и тесты: открытые файлы *.key (0600).
  const keys = {};
  for (const name of KEY_NAMES) {
    const file = path.join(dir, `${name}.key`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, `${bytesToHex(secp256k1.utils.randomPrivateKey())}\n`, { mode: 0o600, flag: 'wx' });
    keys[name] = hexToBytes(fs.readFileSync(file, 'utf8').trim());
  }
  return keys;
}
export const addressOf = (key) => createAddressFromPrivateKey(key).toString();
export const keyFile = (dataDir, name) => path.join(dataDir, 'keys', `${name}.key`);
