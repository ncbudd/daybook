// Daybook: the few files the server keeps in its data folder.
//
//   auth.json      user name, password hash, authenticator secret (sealed:
//                  totpBox, with the same key and scheme as fastmail.json), recovery
//                  code hashes, the last one-time code step used, the count
//                  and lock for wrong codes typed with the right password
//                  (codeLock), addresses that signed in before (knownKeys),
//                  and an integrity check over all of it (mac, keyed from the
//                  sealing key: see withAuthMac in crypto.mjs)
//   sessions.json  signed-in browsers (hashes of their tokens, never the tokens),
//                  each with its own integrity check (mac) like auth.json's
//   fastmail.json  the Fastmail app password set from the settings page, sealed
//   secret.key     the 32-byte key that seals both (legacy: DAYBOOK_ENCRYPTION_KEY or
//                  DAYBOOK_ENCRYPTION_KEY_FILE keep the key out of this folder, and
//                  remove this file at the next start)
//
// Writes go to a temporary file that is flushed to the disk and then renamed
// over the old one, so a crash, a power cut or a full disk never leaves half a
// file. Files are readable by the server's user only.
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, open as openFile, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { checkAuthMac, checkSessionMac, open, seal, sealAuthSecret, withAuthMac, withSessionMac } from './crypto.mjs';

/** What changedAt compares: a rename onto a new file changes the inode even when the timestamp cannot. */
const stampOf = (st) => `${st.ino}:${st.mtimeMs}:${st.size}`;

export function createStore(dir) {
  const path = (name) => join(dir, name);
  let ready;

  async function ensureDir() {
    ready ??= mkdir(dir, { recursive: true, mode: 0o700 })
      .then(() => undefined)
      .catch((err) => {
        ready = undefined;
        throw err;
      });
    return ready;
  }

  /** Writes a new file and flushes it to the disk. `flag` as for open(). */
  async function writeFlushed(file, data, flag) {
    const handle = await openFile(file, flag, 0o600);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  /** Flushes the folder itself, which holds the names a rename changed. Windows and some mounts cannot, and need not. */
  async function flushDir() {
    let handle;
    try {
      handle = await openFile(dir, 'r');
      await handle.sync();
    } catch {
      /* not supported here */
    } finally {
      await handle?.close().catch(() => {});
    }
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
      throw Object.assign(new Error(`Daybook data file ${name} is damaged; fix or remove it`), { code: 'EDAMAGED' });
    }
  }

  /**
   * Like read, but a damaged file counts as one that does not exist: it is
   * renamed to `<name>.damaged-<time>`, and that is logged. Only for a file
   * that Daybook can do without (sessions.json); never for auth.json, which
   * has to keep failing closed.
   */
  async function readOrSetAside(name, fallback = null) {
    try {
      return await read(name, fallback);
    } catch (err) {
      if (err?.code !== 'EDAMAGED') throw err;
      const aside = `${name}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      const kept = await rename(path(name), path(aside)).then(
        () => `kept as ${aside}`,
        (cause) => `it could not be renamed: ${cause?.code ?? cause}`,
      );
      console.error(`daybook: ${name} is damaged, so it counts as empty (${kept})`);
      return fallback;
    }
  }

  // Writes of one file are put in line, so two quick changes cannot interleave.
  // Each resolves to the stamp (see changedAt) of the file it wrote, taken before
  // the rename: a write by another process just after it cannot be mistaken for it.
  const queues = new Map();
  function write(name, value) {
    const run = async () => {
      await ensureDir();
      const tmp = path(`${name}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
      try {
        // On the disk before it takes the old file's place: otherwise a power cut could leave an empty file under the name.
        await writeFlushed(tmp, `${JSON.stringify(value, null, 2)}\n`, 'w');
        const written = stampOf(await stat(tmp));
        await rename(tmp, path(name));
        await flushDir();
        return written;
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
    };
    const next = (queues.get(name) ?? Promise.resolve()).then(run, run);
    queues.set(name, next.catch(() => {}));
    return next;
  }

  /** The key that seals secrets, as the owner wrote it: 64 hex characters or base64 of 32 bytes. */
  function parseKey(text, where) {
    const clean = String(text).trim();
    let key = null;
    if (/^[0-9a-f]{64}$/i.test(clean)) key = Buffer.from(clean, 'hex');
    else if (/^[A-Za-z0-9+/]{43}=?$/.test(clean)) key = Buffer.from(clean, 'base64');
    else if (/^[A-Za-z0-9_-]{43}=?$/.test(clean)) key = Buffer.from(clean, 'base64url');
    if (!key || key.length !== 32) throw new Error(`${where} must be 32 bytes (64 hex characters or base64)`);
    return key;
  }

  /** The legacy key file (32 raw bytes), or null when there is none. */
  async function legacyKey() {
    let key;
    try {
      key = await readFile(path('secret.key'));
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
    if (key.length !== 32) throw new Error('Daybook secret.key is damaged; restore it from a backup, or remove it and set the Fastmail app password and authenticator again');
    return key;
  }

  /** The key from DAYBOOK_ENCRYPTION_KEY, else from the file DAYBOOK_ENCRYPTION_KEY_FILE names; null when neither is set. */
  async function configuredKey(envKey, keyFile) {
    if (envKey && envKey.trim()) return { key: parseKey(envKey, 'DAYBOOK_ENCRYPTION_KEY'), source: 'env' };
    if (keyFile && keyFile.trim()) {
      let raw;
      try {
        raw = await readFile(keyFile.trim());
      } catch {
        throw new Error('DAYBOOK_ENCRYPTION_KEY_FILE is set but its file cannot be read; refusing to start so no secret is sealed with another key');
      }
      // The same text format as the variable; a file of exactly 32 raw bytes (the old secret.key) works too.
      const key = raw.length === 32 ? raw : parseKey(raw.toString('utf8'), 'The file named by DAYBOOK_ENCRYPTION_KEY_FILE');
      return { key, source: 'file' };
    }
    return null;
  }

  /** Whether anything on disk is sealed (so a key made up now could never open it). */
  async function hasSealed() {
    const fastmail = await read('fastmail.json');
    const auth = await read('auth.json');
    return Boolean(fastmail?.box || auth?.totpBox);
  }

  /** Moves everything sealed with `oldKey` to `newKey`, then removes secret.key. Idempotent; on any failure secret.key stays. */
  async function moveKey(newKey, oldKey) {
    if (newKey.equals(oldKey)) {
      await rm(path('secret.key'));
      return;
    }
    const reseal = (box, what) => {
      try {
        open(newKey, box);
        return null; // already under the new key (an earlier start was interrupted)
      } catch {
        // not the new key's: try the old one
      }
      try {
        return seal(newKey, open(oldKey, box));
      } catch {
        throw new Error(`the ${what} opens with neither the configured key nor secret.key`);
      }
    };
    try {
      const writes = [];
      const fastmail = await read('fastmail.json');
      if (fastmail?.box) {
        const box = reseal(fastmail.box, 'saved Fastmail password');
        if (box) writes.push(['fastmail.json', { ...fastmail, box }]);
      }
      const auth = await read('auth.json');
      let next = auth;
      if (auth?.totpBox) {
        const box = reseal(auth.totpBox, 'authenticator secret');
        if (box) next = { ...auth, totpBox: box };
      } else if (auth?.totpSecret) {
        next = sealAuthSecret(newKey, auth);
      }
      if (auth && auth.mac !== undefined) {
        // The integrity check follows the key; a file whose check holds under neither key is not blessed by the move.
        const underNew = checkAuthMac(newKey, auth) === 'ok';
        if (!underNew && checkAuthMac(oldKey, auth) !== 'ok') throw new Error('auth.json fails its integrity check under both the configured key and secret.key');
        if (next !== auth || !underNew) writes.push(['auth.json', withAuthMac(newKey, next)]);
      } else if (next !== auth) {
        writes.push(['auth.json', next]);
      }
      // Signed-in browsers stay signed in: their checks move to the new key too (one that holds under neither is dropped).
      // (A damaged list is left for the server to report; it holds no secret.)
      const sessions = await read('sessions.json', []).catch(() => null);
      if (Array.isArray(sessions) && sessions.some((s) => s?.mac !== undefined && checkSessionMac(newKey, s) !== 'ok')) {
        const moved = sessions.flatMap((s) => {
          if (s?.mac === undefined || checkSessionMac(newKey, s) === 'ok') return [s];
          return checkSessionMac(oldKey, s) === 'ok' ? [withSessionMac(newKey, s)] : [];
        });
        writes.push(['sessions.json', moved]);
      }
      for (const [name, value] of writes) await write(name, value);
      // The old key goes only once the files under the new one are on the disk, those of an interrupted start included.
      await flushDir();
      await rm(path('secret.key'));
    } catch (err) {
      throw new Error(`Daybook could not move its secrets to the key from DAYBOOK_ENCRYPTION_KEY(_FILE): ${err?.message ?? err}. Nothing was lost: secret.key is kept. Fix the key (or unset it) and start again.`);
    }
  }

  /**
   * The key that seals secrets. Order: `envKey`, then the file `keyFile` names,
   * then secret.key in the data folder (legacy), else a new secret.key (fresh
   * install). A key from the environment or a file takes over from secret.key
   * (see moveKey). `warn` gets one line when the key lives in the data folder.
   */
  async function encryptionKey(envKey, keyFile, warn = () => {}) {
    const configured = await configuredKey(envKey, keyFile);
    const legacy = await legacyKey();
    if (configured) {
      if (legacy) await moveKey(configured.key, legacy);
      return configured.key;
    }
    const advice = 'the key sealing the saved passwords is stored in the data folder next to them, so a backup of it holds both; set DAYBOOK_ENCRYPTION_KEY or DAYBOOK_ENCRYPTION_KEY_FILE (node server/daybook/cli.mjs key shows the current key)';
    if (legacy) {
      warn(`daybook: ${advice}`);
      return legacy;
    }
    if (await hasSealed()) throw new Error('Daybook has sealed secrets but no key: set DAYBOOK_ENCRYPTION_KEY or DAYBOOK_ENCRYPTION_KEY_FILE to the key they were sealed with (a new key could not open them)');
    await ensureDir();
    const key = randomBytes(32);
    try {
      // 'wx': if two starts race, the second one fails instead of replacing the key.
      // On the disk before anything is sealed with it.
      await writeFlushed(path('secret.key'), key, 'wx');
      await flushDir();
    } catch (err) {
      if (err?.code === 'EEXIST') return readFile(path('secret.key'));
      throw err;
    }
    await chmod(path('secret.key'), 0o600).catch(() => {});
    warn(`daybook: made a new key in the data folder; ${advice}`);
    return key;
  }

  /** The key now in use as `{ key, source }` ("env", "file", "data-folder"), or null before one exists. Makes and moves nothing. */
  async function currentKey(envKey, keyFile) {
    const configured = await configuredKey(envKey, keyFile);
    if (configured) return configured;
    const legacy = await legacyKey();
    return legacy ? { key: legacy, source: 'data-folder' } : null;
  }

  /**
   * A stamp that changes whenever the file is written: inode, change time and
   * size, or 0 when it does not exist. Every write is a rename onto a new file,
   * so even on a disk with coarse timestamps (some FUSE, NFS and SMB mounts) a
   * change by the command line in the same tick as the server's own is seen.
   */
  async function changedAt(name) {
    try {
      return stampOf(await stat(path(name)));
    } catch (err) {
      if (err?.code === 'ENOENT') return 0;
      throw err;
    }
  }

  return { dir, read, readOrSetAside, write, encryptionKey, currentKey, changedAt };
}
