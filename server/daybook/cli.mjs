#!/usr/bin/env node
// Daybook account tools, run on the server (Unraid: the container's console):
//
//   node server/daybook/cli.mjs setup            create the login: user name, password, authenticator app
//   node server/daybook/cli.mjs set-password     change the password (signs every browser out)
//   node server/daybook/cli.mjs reset-2fa        new authenticator secret + recovery codes (signs everybody out)
//   node server/daybook/cli.mjs recovery-codes   ten new recovery codes (the old ones stop working)
//   node server/daybook/cli.mjs revoke-sessions  sign every browser out
//   node server/daybook/cli.mjs unlock           end the lock on one-time codes after repeated wrong codes
//   node server/daybook/cli.mjs status           what is set up (shows no secrets)
//
// The data folder is DAYBOOK_DATA_DIR (default /data).
import { createInterface } from 'node:readline';
import { hashPassword, newRecoveryCodes, newTotpSecret, normaliseRecoveryCode, sha256, totpUri, verifyTotp } from './crypto.mjs';
import { createStore } from './store.mjs';

const MIN_PASSWORD = 12;

function prompter() {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  const lines = [];
  const waiting = [];
  rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)));
  rl.on('close', () => waiting.splice(0).forEach((resolve) => resolve(null)));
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

async function main() {
  const [command = 'help', ...args] = process.argv.slice(2);
  const force = args.includes('--force');
  const store = createStore(process.env.DAYBOOK_DATA_DIR ?? '/data');
  const auth = await store.read('auth.json');
  const io = prompter();
  try {
    switch (command) {
      case 'setup': {
        if (auth && !force) {
          console.log('Daybook is already set up. Use set-password or reset-2fa, or setup --force to start over.');
          process.exitCode = 1;
          return;
        }
        const username = ((await io.ask('User name [nick]: ')) ?? '').trim() || 'nick';
        const passwordHash = await hashPassword(await askPassword(io));
        const { secret, step } = await enrollAuthenticator(io, username);
        const codes = newRecoveryCodes();
        await store.write('auth.json', {
          username,
          passwordHash,
          totpSecret: secret,
          lastTotpStep: step,
          recoveryCodes: codes.map((c) => sha256(normaliseRecoveryCode(c))),
          created: Date.now(),
        });
        await store.write('sessions.json', []);
        printRecoveryCodes(codes);
        console.log(`Done. Sign in at your Daybook address as "${username}".`);
        return;
      }
      case 'set-password': {
        if (!auth) throw new Error('Run setup first.');
        const passwordHash = await hashPassword(await askPassword(io));
        // A new password ends any lock on codes (it was there because the old password was known).
        const rest = { ...auth };
        delete rest.codeLock;
        await store.write('auth.json', { ...rest, passwordHash });
        await store.write('sessions.json', []);
        console.log('Password changed. Every browser has been signed out.');
        return;
      }
      case 'reset-2fa': {
        if (!auth) throw new Error('Run setup first.');
        const { secret, step } = await enrollAuthenticator(io, auth.username);
        const codes = newRecoveryCodes();
        const rest = { ...auth };
        delete rest.codeLock;
        await store.write('auth.json', { ...rest, totpSecret: secret, lastTotpStep: step, recoveryCodes: codes.map((c) => sha256(normaliseRecoveryCode(c))) });
        await store.write('sessions.json', []);
        printRecoveryCodes(codes);
        console.log('New authenticator set. Remove the old Daybook entry from the app. Every browser has been signed out.');
        return;
      }
      case 'recovery-codes': {
        if (!auth) throw new Error('Run setup first.');
        const codes = newRecoveryCodes();
        await store.write('auth.json', { ...auth, recoveryCodes: codes.map((c) => sha256(normaliseRecoveryCode(c))) });
        printRecoveryCodes(codes);
        console.log('The old recovery codes no longer work.');
        return;
      }
      case 'revoke-sessions': {
        await store.write('sessions.json', []);
        console.log('Every browser has been signed out.');
        return;
      }
      case 'unlock': {
        if (!auth) throw new Error('Run setup first.');
        const rest = { ...auth };
        delete rest.codeLock;
        await store.write('auth.json', rest);
        console.log('One-time codes work again. If you did not type the wrong codes yourself, change the password (set-password).');
        return;
      }
      case 'status': {
        const sessions = (await store.read('sessions.json', [])).filter((s) => s.expires > Date.now());
        const fastmail = await store.read('fastmail.json');
        console.log(`Set up:          ${auth ? `yes, user "${auth.username}"` : 'no (run setup)'}`);
        if (auth) console.log(`Recovery codes:  ${(auth.recoveryCodes ?? []).length} left`);
        if (auth?.codeLock?.until > Date.now()) console.log(`Codes locked:    until ${new Date(auth.codeLock.until).toLocaleString()} after ${auth.codeLock.count} wrong codes with the right password (unlock ends it)`);
        else if (auth?.codeLock?.count) console.log(`Wrong codes:     ${auth.codeLock.count} recently, typed with the right password`);
        console.log(`Signed in:       ${sessions.length} browser(s)`);
        const envSet = Boolean(process.env.DAYBOOK_FASTMAIL_USERNAME && process.env.DAYBOOK_FASTMAIL_APP_PASSWORD);
        console.log(`Fastmail login:  ${fastmail?.box ? `set in Settings (${fastmail.username})` : envSet ? `from the environment (${process.env.DAYBOOK_FASTMAIL_USERNAME})` : 'not set'}`);
        return;
      }
      default:
        console.log('Commands: setup, set-password, reset-2fa, recovery-codes, revoke-sessions, unlock, status');
    }
  } finally {
    io.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
