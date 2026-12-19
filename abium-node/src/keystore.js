// Зашифрованное хранилище ключей сети Abium: data/keys/keystore.json.
// Каждый ключ шифруется отдельно: scrypt(пароль, соль) → AES-256-GCM (подлинность проверяется тегом).
// Пароль не хранится рядом с ключами. Он берётся (по порядку):
//   1) из systemd credential  $CREDENTIALS_DIRECTORY/abium-keypass (LoadCredential=, виден только сервису);
//   2) из файла, путь в ABIUM_KEY_PASSPHRASE_FILE;
//   3) из переменной ABIUM_KEY_PASSPHRASE (только для разработки).
// Модуль без внешних зависимостей: им пользуются и нода, и сайт (сайту нужен только ключ operator).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
export const keystoreFile = (dataDir) => path.join(dataDir, 'keys', 'keystore.json');

export function readPassphrase(env = process.env) {
  const cred = env.CREDENTIALS_DIRECTORY && path.join(env.CREDENTIALS_DIRECTORY, 'abium-keypass');
  if (cred && fs.existsSync(cred)) return fs.readFileSync(cred, 'utf8').trim();
  if (env.ABIUM_KEY_PASSPHRASE_FILE) return fs.readFileSync(env.ABIUM_KEY_PASSPHRASE_FILE, 'utf8').trim();
  return env.ABIUM_KEY_PASSPHRASE ? String(env.ABIUM_KEY_PASSPHRASE) : null;
}

function kdf(passphrase, salt) {
  if (!passphrase || passphrase.length < 16) throw new Error('Пароль хранилища ключей слишком короткий (нужно от 16 символов)');
  return crypto.scryptSync(passphrase.normalize('NFKC'), salt, 32, SCRYPT);
}

/** Шифрует набор ключей { name: hex } и атомарно записывает keystore.json (права 0600). */
export function writeKeystore(dataDir, keysHex, passphrase) {
  const entries = {};
  for (const [name, hex] of Object.entries(keysHex)) {
    const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', kdf(passphrase, salt), iv);
    c.setAAD(Buffer.from(`abium-key:${name}`));
    const ct = Buffer.concat([c.update(String(hex).replace(/^0x/, ''), 'utf8'), c.final()]);
    entries[name] = { salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
  }
  const file = keystoreFile(dataDir);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, cipher: 'aes-256-gcm', kdf: { name: 'scrypt', ...SCRYPT, maxmem: undefined }, keys: entries }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export const hasKeystore = (dataDir) => fs.existsSync(keystoreFile(dataDir));

/** Расшифровывает ключи (все или только перечисленные). Возвращает { name: '0x…' }. */
export function readKeystore(dataDir, passphrase, names = null) {
  if (!passphrase) throw new Error('Ключи сети зашифрованы, но пароль хранилища не передан (ABIUM_KEY_PASSPHRASE_FILE или systemd LoadCredential=abium-keypass)');
  const ks = JSON.parse(fs.readFileSync(keystoreFile(dataDir), 'utf8'));
  if (ks.v !== 1) throw new Error('Неизвестная версия хранилища ключей');
  const out = {};
  for (const name of names ?? Object.keys(ks.keys)) {
    const e = ks.keys[name];
    if (!e) throw new Error(`В хранилище нет ключа ${name}`);
    const d = crypto.createDecipheriv('aes-256-gcm', kdf(passphrase, Buffer.from(e.salt, 'base64')), Buffer.from(e.iv, 'base64'));
    d.setAAD(Buffer.from(`abium-key:${name}`));
    d.setAuthTag(Buffer.from(e.tag, 'base64'));
    let hex;
    try { hex = Buffer.concat([d.update(Buffer.from(e.ct, 'base64')), d.final()]).toString('utf8'); } catch {
      throw new Error('Неверный пароль хранилища ключей или файл повреждён');
    }
    out[name] = `0x${hex}`;
  }
  return out;
}

/** Ключ для сайта: из хранилища, а без него (разработка) — из открытого файла keys/<name>.key. */
export function readKey(dataDir, name, { env = process.env } = {}) {
  if (hasKeystore(dataDir)) return readKeystore(dataDir, readPassphrase(env), [name])[name];
  if (env.ABIUM_REQUIRE_ENCRYPTED_KEYS === '1') throw new Error('Требуются зашифрованные ключи (keystore.json), а найдены только открытые');
  return fs.readFileSync(path.join(dataDir, 'keys', `${name}.key`), 'utf8').trim();
}
