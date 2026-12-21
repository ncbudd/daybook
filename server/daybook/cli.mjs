#!/usr/bin/env node
// Daybook account tools, run on the server (Unraid: the container's console):
//
//   node server/daybook/cli.mjs setup            create the login: user name, password, authenticator app
//   node server/daybook/cli.mjs set-password     change the password (signs every browser out)
//   node server/daybook/cli.mjs reset-2fa        new authenticator secret + recovery codes (signs everybody out)
//   node server/daybook/cli.mjs recovery-codes   ten new recovery codes (the old ones stop working)
//   node server/daybook/cli.mjs revoke-sessions  sign every browser out
//   node server/daybook/cli.mjs unlock           end the lock on one-time codes after repeated wrong codes
//   node server/daybook/cli.mjs migrate          add the integrity checks to auth.json and sessions from Daybook 1.0.28 or older
//                                                (needed before the first start with DAYBOOK_AUTH_INTEGRITY=required)
//   node server/daybook/cli.mjs status           what is set up (shows no secrets)
//   node server/daybook/cli.mjs key              show the key that seals the saved passwords, to move it out of the data folder
//   node server/daybook/cli.mjs key --new        print a fresh random key (changes nothing)
//
// The data folder is DAYBOOK_DATA_DIR (default /data). The key comes from
// DAYBOOK_ENCRYPTION_KEY, else the file DAYBOOK_ENCRYPTION_KEY_FILE, else secret.key there.
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { checkAuthMac, checkSessionMac, hashPassword, newRecoveryCodes, newTotpSecret, normaliseRecoveryCode, seal, sealAuthSecret, sha256, totpUri, verifyTotp, withAuthMac, withSessionMac } from './crypto.mjs';
import { isSessionActive } from './daybook.mjs';
import { createStore } from './store.mjs';

const MIN_PASSWORD = 12;

function prompter() {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  const lines = [];
  const waiting = [];
  rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)));
  let closed = false;
  rl.on('close', () => {
    closed = true;
    waiting.splice(0).forEach((resolve) => resolve(null));
  });
  let muted = false;
  if (process.stdin.isTTY) {
    const write = rl._writeToOutput?.bind(rl);
    if (write) rl._writeToOutput = (text) => (muted && !/^\r?\n$/.test(text) ? undefined : write(text));
  }
  const ask = (question, { hidden = false } = {}) =>
    new Promise((resolve) => {
      process.stdout.write(question);
      muted = hidden;
      const done = (line) => {
        muted = false;
        if (hidden && process.stdin.isTTY) process.stdout.write('\n');
        resolve(line);
      };
      if (lines.length) done(lines.shift());
      else if (closed) done(null); // stdin ended before the question: no answer will come
      else waiting.push(done);
    });
  return { ask, close: () => rl.close() };
}

async function askPassword(io) {
  for (;;) {
    const first = await io.ask(`New password (at least ${MIN_PASSWORD} characters): `, { hidden: true });
    if (first === null) throw new Error('No password given');
    if (first.length < MIN_PASSWORD) {
      console.log(`Too short. Use at least ${MIN_PASSWORD} characters; a few random words work well.`);
      continue;
    }
    const second = await io.ask('Type it again: ', { hidden: true });
    if (second === first) return first;
    console.log("They don't match. Try again.");
  }
}

/** Shows a new authenticator secret and waits for a code from the app, so a typo is caught now, not at the first sign-in. */
async function enrollAuthenticator(io, username) {
  const secret = newTotpSecret();
  console.log('\nAdd Daybook to your authenticator app (Aegis, 2FAS, Google Authenticator, 1Password, ...):');
  console.log('  Choose "enter a setup key" and type this key:\n');
  // Without spaces: some authenticator apps refuse them as an "illegal character".
  console.log(`    ${secret}\n`);
  console.log('  (Letters A-Z and digits 2-7 only: there is no 0, 1, 8 or 9 in it. Type O, I and B.)\n');
  console.log('  Account: Daybook, type: time-based. Or open this link on the phone:');
  console.log(`    ${totpUri(secret, username)}\n`);
  for (;;) {
    const code = await io.ask('Enter the 6-digit code the app shows now: ');
    if (code === null) throw new Error('No code given');
    const step = verifyTotp(secret, code);
    if (step !== null) return { secret, step };
    console.log("That code doesn't match. Check the key and the phone's clock, then try again.");
  }
}

function printRecoveryCodes(codes) {
  console.log('\nRecovery codes. Each works once in place of the 6-digit code, if you lose the phone.');
  console.log('Print them or store them offline; they are not shown again:\n');
  for (const code of codes) console.log(`    ${code}`);
  console.log('');
}

/** The `key` command: shows the key in use (hex, as DAYBOOK_ENCRYPTION_KEY takes it) or, with --new, a fresh one. */
async function keyCommand(store, args) {
  if (args.includes('--new')) {
    console.log(randomBytes(32).toString('hex'));
    console.error('A new random key. It seals nothing yet: put it in DAYBOOK_ENCRYPTION_KEY (or a file named by DAYBOOK_ENCRYPTION_KEY_FILE) BEFORE the first start, or use `key` to move the existing one.');
    return;
  }
  const found = await store.currentKey(process.env.DAYBOOK_ENCRYPTION_KEY, process.env.DAYBOOK_ENCRYPTION_KEY_FILE);
  if (!found) {
    console.log('There is no key yet (the server makes one at its first start). Use `key --new` to make your own before then.');
    return;
  }
  const where = { env: 'DAYBOOK_ENCRYPTION_KEY', file: 'DAYBOOK_ENCRYPTION_KEY_FILE', 'data-folder': 'secret.key in the data folder' }[found.source];
  console.error(`This is the key now in use (from ${where}). Treat it like a password.`);
  if (found.source === 'data-folder') {
    console.error('A backup of the data folder holds it next to the secrets it seals. To move it out, put the line below in the server environment');
    console.error('(Unraid Compose Manager: compose.override.yaml, under the daybook service: environment), or in a file outside the data folder named by DAYBOOK_ENCRYPTION_KEY_FILE.');
    console.error('At the next start the server uses it, and deletes secret.key from the data folder. Keep a copy of the key somewhere safe: without it the saved Fastmail password and authenticator secret cannot be opened.');
  }
  console.log(`DAYBOOK_ENCRYPTION_KEY=${found.key.toString('hex')}`);
}

async function main() {
  const [command = 'help', ...args] = process.argv.slice(2);
  const force = args.includes('--force');
  const store = createStore((process.env.DAYBOOK_DATA_DIR ?? '').trim() ? process.env.DAYBOOK_DATA_DIR : '/data');
  if (command === 'key') return keyCommand(store, args);
  // The same key the server uses; a key from the environment or a file takes over from secret.key here too.
  // Only the commands that seal or write auth.json need it (its integrity check is keyed from it);
  // help and status must not create secret.key.
  const needsKey = ['setup', 'set-password', 'reset-2fa', 'recovery-codes', 'unlock', 'migrate'].includes(command);
  const key = needsKey ? await store.encryptionKey(process.env.DAYBOOK_ENCRYPTION_KEY, process.env.DAYBOOK_ENCRYPTION_KEY_FILE, (line) => console.warn(line)) : null;
  const sealTotp = (secret) => seal(key, secret);
  /** auth.json with a fresh integrity check, as the server expects it. */
  const saveAuth = (value) => store.write('auth.json', withAuthMac(key, value));
  /** A file that fails its check was changed outside Daybook (or made with another key): never built upon. A file without one (1.0.28 or older) is fine. */
  const requireIntact = (auth) => {
    if (auth && checkAuthMac(key, auth) === 'bad') {
      throw new Error('auth.json fails its integrity check: it was changed outside Daybook, or made with another key. Put back the key it was made with, or start over with setup --force.');
    }
  };
  /**
   * auth.json as it is now, checked. The commands that ask questions call it again after the answers and
   * change that: the server goes on meanwhile, and saves used recovery codes and the last code step there.
   */
  const readIntact = async () => {
    const auth = await store.read('auth.json');
    if (!auth) throw new Error('Run setup first.');
    requireIntact(auth);
    return auth;
  };
  const io = prompter();
  try {
    switch (command) {
      case 'setup': {
        const auth = await store.read('auth.json');
        if (auth && !force) {
          console.log('Daybook is already set up. Use set-password or reset-2fa, or setup --force to start over.');
          process.exitCode = 1;
          return;
        }
        const username = ((await io.ask('User name [me]: ')) ?? '').trim() || 'me';
        const passwordHash = await hashPassword(await askPassword(io));
        const { secret, step } = await enrollAuthenticator(io, username);
        const codes = newRecoveryCodes();
        const created = Date.now();
        await saveAuth({
          username,
          passwordHash,
          totpBox: sealTotp(secret),
          lastTotpStep: step,
          recoveryCodes: codes.map((c) => sha256(normaliseRecoveryCode(c))),
          created,
          revokedBefore: created,
        });
        await store.write('sessions.json', []);
        printRecoveryCodes(codes);
        console.log(`Done. Sign in at your Daybook address as "${username}".`);
        return;
      }
      case 'set-password': {
        await readIntact();
        const passwordHash = await hashPassword(await askPassword(io));
        // A new password ends any lock on codes (it was there because the old password was known).
        const rest = { ...(await readIntact()) };
        delete rest.codeLock;
        await saveAuth({ ...rest, passwordHash, revokedBefore: Date.now() });
        await store.write('sessions.json', []);
        console.log('Password changed. Every browser has been signed out.');
        return;
      }
      case 'reset-2fa': {
        const { username } = await readIntact();
        const { secret, step } = await enrollAuthenticator(io, username);
        const codes = newRecoveryCodes();
        const rest = { ...(await readIntact()) };
        delete rest.codeLock;
        delete rest.totpSecret;
        await saveAuth({ ...rest, totpBox: sealTotp(secret), lastTotpStep: step, recoveryCodes: codes.map((c) => sha256(normaliseRecoveryCode(c))), revokedBefore: Date.now() });
        await store.write('sessions.json', []);
        printRecoveryCodes(codes);
        console.log('New authenticator set. Remove the old Daybook entry from the app. Every browser has been signed out.');
        return;
      }
      case 'recovery-codes': {
        const auth = await store.read('auth.json');
        if (!auth) throw new Error('Run setup first.');
        requireIntact(auth);
        const codes = newRecoveryCodes();
        await saveAuth({ ...auth, recoveryCodes: codes.map((c) => sha256(normaliseRecoveryCode(c))) });
        printRecoveryCodes(codes);
        console.log('The old recovery codes no longer work.');
        return;
      }
      case 'revoke-sessions': {
        await store.write('sessions.json', []);
        try {
          const auth = await store.read('auth.json');
          if (auth) {
            const current = await store.currentKey(process.env.DAYBOOK_ENCRYPTION_KEY, process.env.DAYBOOK_ENCRYPTION_KEY_FILE);
            if (current && checkAuthMac(current.key, auth) !== 'bad') {
              await store.write('auth.json', withAuthMac(current.key, { ...auth, revokedBefore: Date.now() }));
            }
          }
        } catch {
          // auth.json is damaged or unreadable; sessions.json was still cleared.
        }
        console.log('Every browser has been signed out.');
        return;
      }
      case 'unlock': {
        const auth = await store.read('auth.json');
        if (!auth) throw new Error('Run setup first.');
        requireIntact(auth);
        const rest = { ...auth };
        delete rest.codeLock;
        await saveAuth(rest);
        console.log('One-time codes work again. If you did not type the wrong codes yourself, change the password (set-password).');
        return;
      }
      case 'migrate': {
        const auth = await store.read('auth.json');
        if (!auth) throw new Error('Run setup first.');
        requireIntact(auth);
        // The owner at the console vouches for the files as they are: a secret kept in the clear is sealed,
        // auth.json and the saved sessions get their integrity checks.
        const authDone = checkAuthMac(key, auth) === 'ok';
        if (!authDone) await saveAuth(sealAuthSecret(key, auth) ?? auth);
        const sessions = await store.read('sessions.json', []);
        const unchecked = Array.isArray(sessions) ? sessions.filter((s) => s && checkSessionMac(key, s) === 'missing').length : 0;
        if (unchecked) await store.write('sessions.json', sessions.map((s) => (s && checkSessionMac(key, s) === 'missing' ? withSessionMac(key, s) : s)));
        console.log(
          authDone && !unchecked
            ? 'auth.json and the saved sessions already carry their integrity checks.'
            : 'auth.json and the saved sessions now carry their integrity checks. With DAYBOOK_AUTH_INTEGRITY=required the server refuses files without them.',
        );
        return;
      }
      case 'status': {
        const auth = await store.read('auth.json');
        // The server's cap: no session outlasts DAYBOOK_SESSION_MAX_DAYS from its sign-in.
        const maxDays = Number(process.env.DAYBOOK_SESSION_MAX_DAYS);
        const maxSessionMs = (Number.isFinite(maxDays) && maxDays > 0 ? maxDays : 90) * 86_400_000;
        const rawSessions = await store.read('sessions.json', []);
        const nowMs = Date.now();
        const sessions = (Array.isArray(rawSessions) ? rawSessions : []).filter((s) => isSessionActive(s, auth, nowMs, maxSessionMs));
        const fastmail = await store.read('fastmail.json');
        console.log(`Set up:          ${auth ? `yes, user "${auth.username}"` : 'no (run setup)'}`);
        if (auth) console.log(`Recovery codes:  ${(auth.recoveryCodes ?? []).length} left`);
        if (auth?.codeLock?.until > Date.now()) console.log(`Codes locked:    until ${new Date(auth.codeLock.until).toLocaleString()} after ${auth.codeLock.count} wrong codes with the right password (unlock ends it)`);
        else if (auth?.codeLock?.count) console.log(`Wrong codes:     ${auth.codeLock.count} recently, typed with the right password`);
        console.log(`Signed in:       ${sessions.length} browser(s)`);
        if (auth) console.log(`Authenticator:   ${auth.totpBox ? 'sealed with the key' : 'in the clear (sealed at the next server start)'}`);
        if (auth) {
          // Checked with the key in use, if there is one yet; status makes no key.
          const current = await store.currentKey(process.env.DAYBOOK_ENCRYPTION_KEY, process.env.DAYBOOK_ENCRYPTION_KEY_FILE).catch(() => null);
          const check = current ? checkAuthMac(current.key, auth) : null;
          const integrity = {
            ok: 'checked, and it holds',
            missing: 'none yet (added at the next server start, or by migrate)',
            bad: 'FAILS: auth.json was changed outside Daybook, or made with another key',
          }[check] ?? 'not checked (no key yet)';
          console.log(`Integrity check: ${integrity}`);
        }
        const envSet = Boolean(process.env.DAYBOOK_FASTMAIL_USERNAME && (process.env.DAYBOOK_FASTMAIL_APP_PASSWORD || process.env.DAYBOOK_FASTMAIL_APP_PASSWORD_FILE));
        console.log(`Fastmail login:  ${fastmail?.box ? `set in Settings (${fastmail.username})` : envSet ? `from the environment (${process.env.DAYBOOK_FASTMAIL_USERNAME})` : 'not set'}`);
        return;
      }
      default:
        console.log('Commands: setup, set-password, reset-2fa, recovery-codes, revoke-sessions, unlock, migrate, status, key');
    }
  } finally {
    io.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
