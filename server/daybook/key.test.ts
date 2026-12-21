import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, open as openFile, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequestHandler } from '../server.mjs';
import { authTotpSecret, checkAuthMac, checkSessionMac, hashPassword, open, seal, sha256, totpAt, totpStep, verifyPassword, withAuthMac } from './crypto.mjs';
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

  it('validates base64 and base64url keys strictly without silently stripping garbage', async () => {
    const raw = randomBytes(32);
    const b64 = raw.toString('base64');
    const b64Unpadded = b64.replace(/=+$/, '');
    const b64Url = raw.toString('base64url');
    // Valid padded base64, unpadded base64, and base64url all decode to the same 32-byte key.
    await writeFile(join(dir, 'fastmail.json'), JSON.stringify({ username: 'me@example.com', box: seal(raw, 'pw'), setAt: 1 }));
    for (const candidate of [b64, b64Unpadded, b64Url]) {
      expect((await make({ DAYBOOK_ENCRYPTION_KEY: candidate }).fastmailCredentials())?.password).toBe('pw');
    }
    // Garbage characters, internal spaces, extra padding, or mixed alphabets are rejected.
    for (const bad of [`!!!${b64}???`, `${b64.slice(0, 10)} ${b64.slice(10)}`, `${b64}=`, `${'a'.repeat(41)}+_=`]) {
      await expect(make({ DAYBOOK_ENCRYPTION_KEY: bad }).ready(), bad).rejects.toThrow(/32 bytes/);
    }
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

  it('removes secret.key only once everything sealed with the new key is on the disk', async () => {
    const oldKey = randomBytes(32);
    const env = { DAYBOOK_ENCRYPTION_KEY: randomBytes(32).toString('hex') };
    await writeFile(join(dir, 'secret.key'), oldKey);
    const fastmail = JSON.stringify({ username: 'me@example.com', box: seal(oldKey, 'pw'), setAt: 1 });
    await writeFile(join(dir, 'fastmail.json'), fastmail);
    await writeAuth({ totpBox: seal(oldKey, SECRET) });
    await writeFile(join(dir, 'auth.json'), JSON.stringify(withAuthMac(oldKey, await json('auth.json'))));
    const probe = await openFile(join(dir, 'secret.key'));
    const sync = vi.spyOn(Object.getPrototypeOf(probe) as FileHandle, 'sync');
    await probe.close();
    // A disk that cannot take the writes: the old key must still be there for the files as they are.
    sync.mockRejectedValue(Object.assign(new Error('disk trouble'), { code: 'EIO' }));
    await expect(make(env).ready()).rejects.toThrow(/disk trouble.*secret\.key is kept/);
    expect(await readFile(join(dir, 'secret.key'))).toEqual(oldKey);
    expect(await readFile(join(dir, 'fastmail.json'), 'utf8')).toBe(fastmail);
    // Otherwise the key is there at every flush, and gone after the last.
    const present: boolean[] = [];
    sync.mockImplementation(async () => void present.push(existsSync(join(dir, 'secret.key'))));
    await make(env).ready();
    expect(present.length).toBeGreaterThanOrEqual(2);
    expect(present).not.toContain(false);
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);
  });

  it('flushes a new secret.key before anything is sealed with it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const probe = await openFile(join(other, 'probe'), 'w');
    const sync = vi.spyOn(Object.getPrototypeOf(probe) as FileHandle, 'sync');
    await probe.close();
    await make().ready();
    expect(sync).toHaveBeenCalled();
    expect(await readFile(join(dir, 'secret.key'))).toHaveLength(32);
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

/** Signs in over HTTP with these fields (the current code by default); the server of an earlier call is closed first. */
async function signInWith(daybook: ReturnType<typeof make>, body: Record<string, unknown> = {}) {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = createServer(createRequestHandler({ root: dir, proxy: async () => false, daybook }));
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  clock += 60_000;
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/daybook/login`, {
    method: 'POST',
    headers: { 'x-daybook-request': '1', 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.5' },
    body: JSON.stringify({ username: 'anna', password: PASSWORD, code: totpAt(SECRET, totpStep(clock)), trusted: true, ...body }),
  });
  const answer = (await res.json()) as { code?: string };
  const token = /^daybook=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  return { status: res.status, code: answer.code as string | undefined, token };
}

const runCli = (args: string[], env: Record<string, string> = {}) =>
  run(process.execPath, [CLI, ...args], { env: { ...process.env, DAYBOOK_DATA_DIR: dir, DAYBOOK_ENCRYPTION_KEY: '', DAYBOOK_ENCRYPTION_KEY_FILE: '', DAYBOOK_AUTH_INTEGRITY: '', ...env } });

/** Whether the server takes this session token (no HTTP needed). */
const signedIn = async (daybook: ReturnType<typeof make>, token: string) => Boolean(await daybook.authenticate({ headers: { cookie: `daybook=${token}` } } as never));

describe('the integrity check of auth.json and the saved sessions', () => {
  const OTHER_SECRET = 'KRUGS4ZANFZSA5DIMUQGC5DUMFRWWZLS';

  it('is added to the files of an older version at the first start; sign-in, codes and sessions keep working', async () => {
    const key = randomBytes(32);
    const env = { DAYBOOK_ENCRYPTION_KEY: key.toString('hex') };
    await writeAuth({ totpBox: seal(key, SECRET), recoveryCodes: [sha256('AAAABBBBCCCC')] });
    // A session saved by 1.0.28: no check of its own.
    const oldToken = 'o'.repeat(43);
    await writeFile(join(dir, 'sessions.json'), JSON.stringify([{ id: 'old', tokenHash: sha256(oldToken), created: clock, lastSeen: clock, expires: clock + 86_400_000, trusted: true, agent: 'x', address: '203.0.113.5' }]));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const daybook = make(env);
    expect(await signedIn(daybook, oldToken)).toBe(true);
    expect((await signInWith(daybook)).status).toBe(200);
    expect(log.mock.calls.flat().join(' ')).toContain('auth.json had no integrity check');
    expect(checkAuthMac(key, await json('auth.json'))).toBe('ok');
    const saved = await json('sessions.json');
    expect(saved.map((s: { id: string }) => s.id)).toContain('old');
    for (const s of saved) expect(checkSessionMac(key, s)).toBe('ok');
    // A recovery code still works, and the old session after a restart.
    expect((await signInWith(make(env), { code: 'AAAA-BBBB-CCCC' })).status).toBe(200);
    expect(await signedIn(make(env), oldToken)).toBe(true);
  });

  it('is added at the start itself, before any request; a refused file does not stop the start', async () => {
    const key = randomBytes(32);
    await writeAuth({ totpBox: seal(key, SECRET) });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await make({ DAYBOOK_ENCRYPTION_KEY: key.toString('hex') }).ready();
    expect(checkAuthMac(key, await json('auth.json'))).toBe('ok');
    await writeAuth({ totpBox: seal(key, SECRET) });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(make({ DAYBOOK_ENCRYPTION_KEY: key.toString('hex'), DAYBOOK_AUTH_INTEGRITY: 'required' }).ready()).resolves.toBeUndefined();
    expect(checkAuthMac(key, await json('auth.json'))).toBe('missing');
  });

  it('refuses an auth.json changed outside Daybook: a password hash, recovery codes or an authenticator secret of somebody else', async () => {
    const key = randomBytes(32);
    const env = { DAYBOOK_ENCRYPTION_KEY: key.toString('hex') };
    await writeAuth({ totpBox: seal(key, SECRET) });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await signInWith(make(env))).status).toBe(200);
    const good = await json('auth.json');
    const ATTACKER = 'somebody else entirely';
    const { totpBox, ...withoutBox } = good;
    expect(totpBox).toBeTruthy();
    const tampered = [
      { file: { ...good, passwordHash: await hashPassword(ATTACKER, FAST) }, body: { password: ATTACKER } },
      { file: { ...good, passwordHash: await hashPassword(ATTACKER, FAST), recoveryCodes: [sha256('ZZZZYYYYXXXX')] }, body: { password: ATTACKER, code: 'ZZZZ-YYYY-XXXX' } },
      // The review's case: the sealed secret dropped for one in the clear that the attacker knows.
      { file: { ...withoutBox, passwordHash: await hashPassword(ATTACKER, FAST), totpSecret: OTHER_SECRET }, body: { password: ATTACKER, code: totpAt(OTHER_SECRET, totpStep(clock + 60_000)) } },
    ];
    for (const { file, body } of tampered) {
      await writeFile(join(dir, 'auth.json'), JSON.stringify(file));
      error.mockClear();
      const daybook = make(env);
      const res = await signInWith(daybook, body);
      expect(res).toMatchObject({ status: 503, code: 'auth-integrity' });
      // The owner is refused too (nothing on disk can be trusted), and the log says why, once.
      expect((await signInWith(daybook)).status).toBe(503);
      expect(error).toHaveBeenCalledTimes(1);
      expect(String(error.mock.calls[0][0])).toContain('fails its integrity check');
      // Nothing was written over the evidence.
      expect(await json('auth.json')).toEqual(JSON.parse(JSON.stringify(file)));
    }
    // The good file back: sign-in works again.
    await writeFile(join(dir, 'auth.json'), JSON.stringify(good));
    expect((await signInWith(make(env))).status).toBe(200);
  });

  it('with DAYBOOK_AUTH_INTEGRITY=required refuses a file without the check, until cli.mjs migrate adds it', async () => {
    const key = randomBytes(32);
    const env = { DAYBOOK_ENCRYPTION_KEY: key.toString('hex'), DAYBOOK_AUTH_INTEGRITY: 'required' };
    await writeAuth({ totpSecret: SECRET });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await signInWith(make(env))).toMatchObject({ status: 503, code: 'auth-integrity' });
    expect(String(error.mock.calls[0][0])).toContain('cli.mjs migrate');
    expect(checkAuthMac(key, await json('auth.json'))).toBe('missing');
    expect((await runCli(['migrate'], env)).stdout).toContain('now carry their integrity checks');
    const migrated = await json('auth.json');
    expect(checkAuthMac(key, migrated)).toBe('ok');
    expect(migrated.totpSecret).toBeUndefined();
    expect(authTotpSecret(key, migrated)).toBe(SECRET);
    expect((await signInWith(make(env))).status).toBe(200);
    expect((await runCli(['migrate'], env)).stdout).toContain('already carry');
    // Stripping the check again (and putting in a secret of one's own) does not get past it.
    const { mac, totpBox, ...stripped } = await json('auth.json');
    expect(mac && totpBox).toBeTruthy();
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ ...stripped, totpSecret: OTHER_SECRET }));
    expect((await signInWith(make(env), { code: totpAt(OTHER_SECRET, totpStep(clock + 60_000)) })).status).toBe(503);
  });

  it('does not take a session added to or changed in sessions.json', async () => {
    const key = randomBytes(32);
    const env = { DAYBOOK_ENCRYPTION_KEY: key.toString('hex') };
    await writeAuth({ totpBox: seal(key, SECRET) });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { token } = await signInWith(make(env));
    expect(token).toBeTruthy();
    const [real] = await json('sessions.json');
    const forgedToken = 'f'.repeat(43);
    const forged = { ...real, id: 'forged', tokenHash: sha256(forgedToken) };
    // With the real one's check, with a made-up check, and the real one made to last a year.
    for (const list of [[real, forged], [real, { ...forged, mac: 'x'.repeat(43) }], [{ ...real, expires: clock + 365 * 86_400_000 }]]) {
      await writeFile(join(dir, 'sessions.json'), JSON.stringify(list));
      const daybook = make(env);
      expect(await signedIn(daybook, forgedToken)).toBe(false);
      if (list.length === 1) expect(await signedIn(daybook, token!)).toBe(false);
      else expect(await signedIn(daybook, token!)).toBe(true);
    }
    expect(error.mock.calls.flat().join(' ')).toContain('sessions.json failed the integrity check');
    // With DAYBOOK_AUTH_INTEGRITY=required, an entry with no check at all is refused too.
    const { mac, ...unchecked } = forged;
    expect(mac).toBe(real.mac);
    await writeFile(join(dir, 'sessions.json'), JSON.stringify([real, unchecked]));
    const strict = make({ ...env, DAYBOOK_AUTH_INTEGRITY: 'required' });
    expect(await signedIn(strict, forgedToken)).toBe(false);
    expect(await signedIn(strict, token!)).toBe(true);
  });

  it('moves with the key: auth.json and the sessions are checked under the new key, and nobody is signed out', async () => {
    const oldKey = randomBytes(32);
    const newKey = randomBytes(32);
    await writeFile(join(dir, 'secret.key'), oldKey);
    await writeAuth({ totpBox: seal(oldKey, SECRET) });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { token } = await signInWith(make());
    expect(checkAuthMac(oldKey, await json('auth.json'))).toBe('ok');
    const daybook = make({ DAYBOOK_ENCRYPTION_KEY: newKey.toString('hex') });
    await daybook.ready();
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);
    expect(checkAuthMac(newKey, await json('auth.json'))).toBe('ok');
    for (const s of await json('sessions.json')) expect(checkSessionMac(newKey, s)).toBe('ok');
    expect(await signedIn(daybook, token!)).toBe(true);
    expect((await signInWith(daybook)).status).toBe(200);
  });

  it('refuses to move the key past an auth.json that fails its check under both keys', async () => {
    const oldKey = randomBytes(32);
    await writeFile(join(dir, 'secret.key'), oldKey);
    await writeAuth({ totpBox: seal(oldKey, SECRET) });
    const checked = withAuthMac(oldKey, await json('auth.json'));
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ ...checked, passwordHash: await hashPassword('another one entirely', FAST) }));
    await expect(make({ DAYBOOK_ENCRYPTION_KEY: randomBytes(32).toString('hex') }).ready()).rejects.toThrow(/integrity check.*secret\.key is kept/);
    expect(await readFile(join(dir, 'secret.key'))).toEqual(oldKey);
  });

  it('is kept by the command line, which builds on no file that fails it', async () => {
    const key = randomBytes(32);
    const env = { DAYBOOK_ENCRYPTION_KEY: key.toString('hex') };
    await writeAuth({ totpBox: seal(key, SECRET) });
    await writeFile(join(dir, 'auth.json'), JSON.stringify(withAuthMac(key, { ...(await json('auth.json')), codeLock: { count: 5, lastAt: 1, until: Date.now() + 1e6 } })));
    expect((await runCli(['status'], env)).stdout).toContain('Integrity check: checked, and it holds');
    expect((await runCli(['unlock'], env)).stdout).toContain('work again');
    expect((await runCli(['recovery-codes'], env)).stdout).toContain('no longer work');
    const after = await json('auth.json');
    expect(after.codeLock).toBeUndefined();
    expect(checkAuthMac(key, after)).toBe('ok');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await signInWith(make(env))).status).toBe(200);
    // Changed outside Daybook: status says so, and unlock, migrate and recovery-codes refuse to bless it.
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ ...(await json('auth.json')), passwordHash: await hashPassword('another one entirely', FAST) }));
    expect((await runCli(['status'], env)).stdout).toContain('Integrity check: FAILS');
    for (const command of ['unlock', 'migrate', 'recovery-codes']) {
      await expect(runCli([command], env), command).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('fails its integrity check') });
    }
  });
});

describe('set-password and reset-2fa, while the server goes on', () => {
  const NEW_PASSWORD = 'an entirely new password';
  const key = randomBytes(32);
  const env = { DAYBOOK_ENCRYPTION_KEY: key.toString('hex') };

  /** Runs a command; `answer` gets what it printed so far and returns the next line to type, or null to wait for more. */
  function converse(command: string, answer: (printed: string) => Promise<string | null>) {
    const child = spawn(process.execPath, [CLI, command], { env: { ...process.env, DAYBOOK_DATA_DIR: dir, DAYBOOK_ENCRYPTION_KEY_FILE: '', DAYBOOK_AUTH_INTEGRITY: '', ...env } });
    return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let busy = Promise.resolve();
      child.stderr.on('data', (c) => (stderr += c));
      child.stdout.on('data', (c) => {
        stdout += c;
        busy = busy.then(async () => {
          const line = await answer(stdout);
          if (line !== null) child.stdin.write(`${line}\n`);
        });
        busy.catch(reject);
      });
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  }
  const save = async (value: object) => writeFile(join(dir, 'auth.json'), JSON.stringify(withAuthMac(key, value)));

  /** Types the new password twice; `meanwhile` runs between the two. */
  const setPassword = (meanwhile: () => Promise<void>) => {
    let asked = 0;
    return converse('set-password', async (printed) => {
      if (asked === 0 && printed.includes('New password')) {
        asked = 1;
        await meanwhile();
        return NEW_PASSWORD;
      }
      if (asked === 1 && printed.includes('Type it again')) {
        asked = 2;
        return NEW_PASSWORD;
      }
      return null;
    });
  };
  /** Reads the new key off the screen and types its code; `meanwhile` runs first. */
  const reset2fa = (meanwhile: () => Promise<void>) => {
    let asked = false;
    return converse('reset-2fa', async (printed) => {
      const secret = /^ {4}([A-Z2-7]{32})$/m.exec(printed)?.[1];
      if (asked || !secret || !printed.includes('Enter the 6-digit code')) return null;
      asked = true;
      await meanwhile();
      return totpAt(secret, totpStep());
    });
  };

  beforeEach(async () => {
    await writeAuth({ totpBox: seal(key, SECRET), recoveryCodes: [sha256('AAAABBBBCCCC'), sha256('DDDDEEEEFFFF')] });
    await save({ ...(await json('auth.json')), knownKeys: ['203.0.113.5'], codeLock: { count: 1, lastAt: 1, until: 0 } });
  });

  it('set-password keeps the used recovery code used and the last code step, and changes the password', async () => {
    const res = await setPassword(async () => {
      // The server, meanwhile: a sign-in with the first recovery code from a new address, then one with a code.
      const auth = await json('auth.json');
      await save({ ...auth, recoveryCodes: auth.recoveryCodes.slice(1), lastTotpStep: 12345, knownKeys: ['203.0.113.9', '203.0.113.5'] });
    });
    expect(res).toMatchObject({ status: 0, stdout: expect.stringContaining('Password changed') });
    const after = await json('auth.json');
    expect(checkAuthMac(key, after)).toBe('ok');
    expect(after.recoveryCodes).toEqual([sha256('DDDDEEEEFFFF')]);
    expect(after.lastTotpStep).toBe(12345);
    expect(after.knownKeys).toEqual(['203.0.113.9', '203.0.113.5']);
    expect(authTotpSecret(key, after)).toBe(SECRET);
    expect(await verifyPassword(NEW_PASSWORD, after.passwordHash)).toBe(true);
    expect(after.codeLock).toBeUndefined();
    expect(after.revokedBefore).toBeGreaterThan(0);
  });

  it('reset-2fa keeps a password changed meanwhile, and replaces the secret and the recovery codes', async () => {
    const passwordHash = await hashPassword(NEW_PASSWORD, FAST);
    const res = await reset2fa(async () => save({ ...(await json('auth.json')), passwordHash, knownKeys: ['203.0.113.9'] }));
    expect(res).toMatchObject({ status: 0, stdout: expect.stringContaining('New authenticator set') });
    const after = await json('auth.json');
    expect(checkAuthMac(key, after)).toBe('ok');
    expect(after.passwordHash).toBe(passwordHash);
    expect(after.knownKeys).toEqual(['203.0.113.9']);
    expect(authTotpSecret(key, after)).not.toBe(SECRET);
    expect(after.recoveryCodes).toHaveLength(10);
    expect(after.recoveryCodes).not.toContain(sha256('DDDDEEEEFFFF'));
  });

  it('build on no file that was tampered with while they waited', async () => {
    for (const command of [setPassword, reset2fa]) {
      let tampered = '';
      const res = await command(async () => {
        tampered = JSON.stringify({ ...(await json('auth.json')), username: 'mallory' });
        await writeFile(join(dir, 'auth.json'), tampered);
      });
      expect(res).toMatchObject({ status: 1, stderr: expect.stringContaining('fails its integrity check') });
      expect(await readFile(join(dir, 'auth.json'), 'utf8')).toBe(tampered);
      await save({ ...JSON.parse(tampered), username: 'anna' });
    }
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

  it('takes a blank DAYBOOK_DATA_DIR as not set, not as the folder it is run in', async () => {
    await writeAuth({});
    const { stdout } = await run(process.execPath, [CLI, 'status'], { cwd: dir, env: { ...process.env, DAYBOOK_DATA_DIR: '' } });
    expect(stdout).toContain('Set up:');
    expect(stdout).not.toContain('anna');
  });

  it('does not count a session past the maximum lifetime or before auth.revokedBefore as signed in', async () => {
    const now = Date.now();
    await writeAuth({ revokedBefore: now - 5000 });
    await writeFile(
      join(dir, 'sessions.json'),
      JSON.stringify([
        { id: 'a', expires: now + 1e6, created: now - 100 * 86_400_000 },
        { id: 'revoked', expires: now + 1e6, created: now - 10_000 },
        { id: 'no-created', expires: now + 1e6 },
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
