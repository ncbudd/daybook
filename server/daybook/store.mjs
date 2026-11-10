// Daybook: the few files the server keeps in its data folder.
//
//   auth.json      user name, password hash, authenticator secret, recovery
//                  code hashes, the last one-time code step used, the count
//                  and lock for wrong codes typed with the right password
//                  (codeLock), addresses that signed in before (knownKeys)
//   sessions.json  signed-in browsers (hashes of their tokens, never the tokens)
//   fastmail.json  the Fastmail app password set from the settings page, sealed
//   secret.key     the 32-byte key that seals it (unless DAYBOOK_ENCRYPTION_KEY)
//
// Writes go to a temporary file that is then renamed over the old one, so a
// crash or a full disk never leaves half a file. Files are readable by the
// server's user only.
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function createStore(dir) {
  const path = (name) => join(dir, name);
  let ready;

  async function ensureDir() {
    ready ??= mkdir(dir, { recursive: true, mode: 0o700 }).then(() => undefined);
    return ready;
  }

  /** The parsed file, or `fallback` when it does not exist. A damaged file is an error, not an empty one. */
  async function read(name, fallback = null) {
    let text;
    try {
      text = await readFile(path(name), 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return fallback;
      throw err;
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`Daybook data file ${name} is damaged; fix or remove it`);
    }
  }

  // Writes of one file are put in line, so two quick changes cannot interleave.
  const queues = new Map();
  function write(name, value) {
    const run = async () => {
      await ensureDir();
      const tmp = path(`${name}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
      await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
      await rename(tmp, path(name));
    };
    const next = (queues.get(name) ?? Promise.resolve()).then(run, run);
    queues.set(name, next.catch(() => {}));
    return next;
  }

  /** The key that seals secrets: from `envKey` (64 hex characters or base64 of 32 bytes), else secret.key, made on first use. */
  async function encryptionKey(envKey) {
    if (envKey) {
      const text = envKey.trim();
      const key = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64');
      if (key.length !== 32) throw new Error('DAYBOOK_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)');
      return key;
    }
    try {
      const key = await readFile(path('secret.key'));
      if (key.length === 32) return key;
      throw new Error('Daybook secret.key is damaged; remove it and set the Fastmail app password again');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    await ensureDir();
    const key = randomBytes(32);
    try {
      // 'wx': if two starts race, the second one fails instead of replacing the key.
      await writeFile(path('secret.key'), key, { mode: 0o600, flag: 'wx' });
    } catch (err) {
      if (err?.code === 'EEXIST') return readFile(path('secret.key'));
      throw err;
    }
    await chmod(path('secret.key'), 0o600).catch(() => {});
    return key;
  }

  /** When the file last changed (ms), or 0 when it does not exist. */
  async function changedAt(name) {
    try {
      return (await stat(path(name))).mtimeMs;
    } catch (err) {
      if (err?.code === 'ENOENT') return 0;
      throw err;
    }
  }

  return { dir, read, write, encryptionKey, changedAt };
}
