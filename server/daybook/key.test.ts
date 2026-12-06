import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequestHandler } from '../server.mjs';
import { authTotpSecret, hashPassword, open, seal, totpAt, totpStep } from './crypto.mjs';
import { createDaybook } from './daybook.mjs';

const run = promisify(execFile);
const FAST = { N: 1024, r: 8, p: 1, keyLength: 32 };
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const PASSWORD = 'correct horse battery staple';
const START = Date.UTC(2026, 10, 4, 18, 0, 0);
const CLI = join(__dirname, 'cli.mjs');

let dir: string;
let other: string;
let server: Server | undefined;
let clock: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybook-key-'));
  other = await mkdtemp(join(tmpdir(), 'daybook-keyfile-'));
  clock = START;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  await rm(dir, { recursive: true, force: true });
  await rm(other, { recursive: true, force: true });
});

const json = async (name: string) => JSON.parse(await readFile(join(dir, name), 'utf8'));

async function writeAuth(extra: Record<string, unknown>) {
  await writeFile(
    join(dir, 'auth.json'),
    JSON.stringify({ username: 'anna', passwordHash: await hashPassword(PASSWORD, FAST), lastTotpStep: -1, recoveryCodes: [], ...extra }),
  );
}

function make(env: Record<string, string> = {}) {
  return createDaybook({ dataDir: dir, env, now: () => clock, publicHosts: null, secureCookies: false, attemptGapMs: 0, busyGapMs: 0, failedCheckMs: 0, trustProxy: 1 });
}

/** Signs in over HTTP with the current time's code; each call moves the clock on, since a code works once. */
async function login(daybook: ReturnType<typeof make>) {
  server = createServer(createRequestHandler({ root: dir, proxy: async () => false, daybook }));
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  clock += 60_000;
  const code = totpAt(SECRET, totpStep(clock));
  const res = await fetch(`${base}/api/daybook/login`, {
    method: 'POST',
    headers: { 'x-daybook-request': '1', 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.5' },
    body: JSON.stringify({ username: 'anna', password: PASSWORD, code }),
  });
  return res.status;
}

describe('where the sealing key lives', () => {
  it('starts on a fresh install, makes secret.key and warns once (without the key)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const daybook = make();
    await daybook.ready();
    const key = await readFile(join(dir, 'secret.key'));
    expect(key).toHaveLength(32);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('DAYBOOK_ENCRYPTION_KEY');
    expect(line).not.toContain(key.toString('hex'));
    expect(line).not.toContain(key.toString('base64'));
  });

  it('prefers the variable, then the file, then secret.key', async () => {
    const legacy = randomBytes(32);
    const fromFile = randomBytes(32);
    const fromEnv = randomBytes(32);
    await writeFile(join(other, 'key.txt'), `${fromFile.toString('hex')}\n`);
    await writeFile(join(dir, 'fastmail.json'), JSON.stringify({ username: 'me@example.com', box: seal(legacy, 'pw'), setAt: 1 }));
    await writeFile(join(dir, 'secret.key'), legacy);

    // 1. no variable, no file: the legacy key is used and kept
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await make().fastmailCredentials())?.password).toBe('pw');
    expect(existsSync(join(dir, 'secret.key'))).toBe(true);

    // 2. the file wins over secret.key: the secret moves to it, secret.key goes
    expect((await make({ DAYBOOK_ENCRYPTION_KEY_FILE: join(other, 'key.txt') }).fastmailCredentials())?.password).toBe('pw');
    expect(open(fromFile, (await json('fastmail.json')).box)).toBe('pw');
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);

    // 3. the variable wins over the file
    const daybook = make({ DAYBOOK_ENCRYPTION_KEY: fromEnv.toString('base64'), DAYBOOK_ENCRYPTION_KEY_FILE: join(other, 'key.txt') });
    await writeFile(join(dir, 'secret.key'), fromFile);
    expect((await daybook.fastmailCredentials())?.password).toBe('pw');
    expect(open(fromEnv, (await json('fastmail.json')).box)).toBe('pw');
  });

  it('refuses a key that is not 32 bytes, and a key file that cannot be read', async () => {
    await expect(make({ DAYBOOK_ENCRYPTION_KEY: 'abcd' }).ready()).rejects.toThrow(/32 bytes/);
    await expect(make({ DAYBOOK_ENCRYPTION_KEY_FILE: join(other, 'missing') }).ready()).rejects.toThrow(/cannot be read/);
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);
  });

  it('refuses to invent a key when something is sealed and no key is given', async () => {
    await writeFile(join(dir, 'fastmail.json'), JSON.stringify({ username: 'me@example.com', box: seal(randomBytes(32), 'pw'), setAt: 1 }));
    await expect(make().ready()).rejects.toThrow(/no key/);
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);
  });

  it('deletes secret.key when the configured key is the same one', async () => {
    const key = randomBytes(32);
    await writeFile(join(dir, 'secret.key'), key);
    await writeFile(join(dir, 'fastmail.json'), JSON.stringify({ username: 'me@example.com', box: seal(key, 'pw'), setAt: 1 }));
    const before = await readFile(join(dir, 'fastmail.json'), 'utf8');
    const daybook = make({ DAYBOOK_ENCRYPTION_KEY: key.toString('hex') });
    await daybook.ready();
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);
    expect(await readFile(join(dir, 'fastmail.json'), 'utf8')).toBe(before);
    expect((await daybook.fastmailCredentials())?.password).toBe('pw');
  });

  it('re-seals the Fastmail password and the authenticator secret under a different key', async () => {
    const oldKey = randomBytes(32);
    const newKey = randomBytes(32);
    await writeFile(join(dir, 'secret.key'), oldKey);
    await writeFile(join(dir, 'fastmail.json'), JSON.stringify({ username: 'me@example.com', box: seal(oldKey, 'pw'), setAt: 1 }));
    await writeAuth({ totpBox: seal(oldKey, SECRET) });
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const daybook = make({ DAYBOOK_ENCRYPTION_KEY: newKey.toString('hex') });
    await daybook.ready();
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);
    expect(open(newKey, (await json('fastmail.json')).box)).toBe('pw');
    expect(authTotpSecret(newKey, await json('auth.json'))).toBe(SECRET);
    expect((await daybook.fastmailCredentials())?.password).toBe('pw');
    expect(await login(daybook)).toBe(200);
    expect(log).not.toHaveBeenCalled();
  });

  it('keeps secret.key and refuses to start when a secret cannot be moved', async () => {
    const oldKey = randomBytes(32);
    const newKey = randomBytes(32);
    await writeFile(join(dir, 'secret.key'), oldKey);
    const fastmail = JSON.stringify({ username: 'me@example.com', box: seal(oldKey, 'pw'), setAt: 1 });
    await writeFile(join(dir, 'fastmail.json'), fastmail);
    // The authenticator secret was sealed with some third key: the move cannot be completed.
    await writeAuth({ totpBox: seal(randomBytes(32), SECRET) });
    await expect(make({ DAYBOOK_ENCRYPTION_KEY: newKey.toString('hex') }).ready()).rejects.toThrow(/secret\.key is kept/);
    expect(await readFile(join(dir, 'secret.key'))).toEqual(oldKey);
    // Nothing was half-moved.
    expect(await readFile(join(dir, 'fastmail.json'), 'utf8')).toBe(fastmail);
  });

  it('survives a start that was interrupted halfway', async () => {
    const oldKey = randomBytes(32);
    const newKey = randomBytes(32);
    await writeFile(join(dir, 'secret.key'), oldKey);
    // fastmail.json already moved, auth.json not yet
    await writeFile(join(dir, 'fastmail.json'), JSON.stringify({ username: 'me@example.com', box: seal(newKey, 'pw'), setAt: 1 }));
    await writeAuth({ totpBox: seal(oldKey, SECRET) });
    await make({ DAYBOOK_ENCRYPTION_KEY: newKey.toString('hex') }).ready();
    expect(authTotpSecret(newKey, await json('auth.json'))).toBe(SECRET);
    expect(open(newKey, (await json('fastmail.json')).box)).toBe('pw');
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);
  });

  it('never prints key material', async () => {
    const oldKey = randomBytes(32);
    const newKey = randomBytes(32);
    const spies = (['log', 'warn', 'error', 'info'] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    await writeFile(join(dir, 'secret.key'), oldKey);
    await writeAuth({ totpSecret: SECRET });
    await make().ready();
    await rm(join(dir, 'secret.key'));
    await writeFile(join(dir, 'secret.key'), oldKey);
    await expect(make({ DAYBOOK_ENCRYPTION_KEY: newKey.toString('hex').slice(0, 60) }).ready()).rejects.toThrow();
    await make({ DAYBOOK_ENCRYPTION_KEY: newKey.toString('hex') }).ready();
    const output = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    for (const key of [oldKey, newKey]) for (const form of [key.toString('hex'), key.toString('base64'), key.toString('base64url')]) expect(output).not.toContain(form);
  });
});

describe('the authenticator secret at rest', () => {
  it('seals a plaintext secret at start and sign-in with a code still works', async () => {
    await writeAuth({ totpSecret: SECRET });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const daybook = make();
    expect(await login(daybook)).toBe(200);
    const auth = await json('auth.json');
    expect(auth.totpSecret).toBeUndefined();
    expect(auth.totpBox).toMatch(/^v1\./);
    expect(JSON.stringify(auth)).not.toContain(SECRET);
    expect(authTotpSecret(await readFile(join(dir, 'secret.key')), auth)).toBe(SECRET);
  });

  it('seals it with the configured key too, and the same code is not accepted twice', async () => {
    const key = randomBytes(32);
    await writeAuth({ totpSecret: SECRET });
    const daybook = make({ DAYBOOK_ENCRYPTION_KEY: key.toString('hex') });
    await daybook.ready();
    expect(authTotpSecret(key, await json('auth.json'))).toBe(SECRET);
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);
    expect(await login(daybook)).toBe(200);
    clock -= 60_000; // the same time step again: a replay
    expect(await login(daybook)).toBe(401);
  });

  it('turns a wrong key into a failed sign-in, not a crash', async () => {
    await writeAuth({ totpBox: seal(randomBytes(32), SECRET) });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await login(make({ DAYBOOK_ENCRYPTION_KEY: randomBytes(32).toString('hex') }))).toBe(401);
  });
});

describe('cli key', () => {
  const cli = (args: string[], env: Record<string, string> = {}) =>
    run(process.execPath, [CLI, ...args], { env: { ...process.env, DAYBOOK_DATA_DIR: dir, DAYBOOK_ENCRYPTION_KEY: '', DAYBOOK_ENCRYPTION_KEY_FILE: '', ...env } });

  it('prints a fresh key in env format with --new, and changes nothing', async () => {
    const { stdout } = await cli(['key', '--new']);
    expect(stdout.trim()).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);
  });

  it('prints the key in use: from secret.key, from the variable, from the file', async () => {
    const legacy = randomBytes(32);
    await writeFile(join(dir, 'secret.key'), legacy);
    expect((await cli(['key'])).stdout.trim()).toBe(`DAYBOOK_ENCRYPTION_KEY=${legacy.toString('hex')}`);
    const viaEnv = randomBytes(32);
    expect((await cli(['key'], { DAYBOOK_ENCRYPTION_KEY: viaEnv.toString('base64') })).stdout.trim()).toBe(`DAYBOOK_ENCRYPTION_KEY=${viaEnv.toString('hex')}`);
    const viaFile = randomBytes(32);
    await writeFile(join(other, 'k'), viaFile.toString('hex'));
    expect((await cli(['key'], { DAYBOOK_ENCRYPTION_KEY_FILE: join(other, 'k') })).stdout.trim()).toBe(`DAYBOOK_ENCRYPTION_KEY=${viaFile.toString('hex')}`);
  });

  it('keeps unlock and status working with the key from the environment, with a sealed secret', async () => {
    const key = randomBytes(32);
    await writeAuth({ totpBox: seal(key, SECRET), codeLock: { count: 5, until: Date.now() + 1e6 } });
    const env = { DAYBOOK_ENCRYPTION_KEY: key.toString('hex') };
    expect((await cli(['unlock'], env)).stdout).toContain('work again');
    expect((await json('auth.json')).codeLock).toBeUndefined();
    expect((await cli(['status'], env)).stdout).toContain('sealed');
  });

  it('does not create secret.key for help or status', async () => {
    expect((await cli(['help'])).stdout).toContain('Commands:');
    expect((await cli(['status'])).stdout).toContain('Set up:');
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);
  });

  it('does not count a session past the maximum lifetime as signed in', async () => {
    const now = Date.now();
    await writeFile(
      join(dir, 'sessions.json'),
      JSON.stringify([
        { id: 'a', expires: now + 1e6, created: now - 100 * 86_400_000 },
        { id: 'b', expires: now + 1e6, created: now - 1000 },
      ]),
    );
    expect((await cli(['status'])).stdout).toContain('Signed in:       1 browser(s)');
  });

  it('fails instead of exiting quietly when stdin ends before the answers', async () => {
    const child = cli(['setup']);
    child.child.stdin?.end();
    await expect(child).rejects.toMatchObject({ code: 1 });
  });
});
