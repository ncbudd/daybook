import { mkdir, mkdtemp, open as openFile, readdir, readFile, rm, stat, utimes, writeFile, type FileHandle } from 'node:fs/promises';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequestHandler } from '../server.mjs';
import {
  base32Decode,
  base32Encode,
  checkAuthMac,
  checkSessionMac,
  hashPassword,
  newRecoveryCodes,
  normaliseRecoveryCode,
  open,
  seal,
  sha256,
  totpAt,
  totpStep,
  verifyPassword,
  verifyTotp,
  withAuthMac,
  withSessionMac,
} from './crypto.mjs';
import { createDaybook, type DaybookOptions } from './daybook.mjs';
import { createStore } from './store.mjs';

const FAST = { N: 1024, r: 8, p: 1, keyLength: 32 };
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const PASSWORD = 'correct horse battery staple';
const START = Date.UTC(2026, 10, 4, 18, 0, 0);

describe('crypto', () => {
  it('matches the RFC 6238 test vectors', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totpAt(secret, Math.floor(59 / 30), 8)).toBe('94287082');
    expect(totpAt(secret, Math.floor(1111111109 / 30), 8)).toBe('07081804');
    expect(totpAt(secret, Math.floor(20000000000 / 30), 8)).toBe('65353130');
  });

  it('round-trips base32', () => {
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 7]);
    expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
    expect(() => base32Decode('not base32!')).toThrow();
  });

  it('accepts a code one step either side, and never the same step twice', () => {
    const step = totpStep(START);
    expect(verifyTotp(SECRET, totpAt(SECRET, step), { nowMs: START })).toBe(step);
    expect(verifyTotp(SECRET, totpAt(SECRET, step - 1), { nowMs: START })).toBe(step - 1);
    expect(verifyTotp(SECRET, totpAt(SECRET, step + 2), { nowMs: START })).toBeNull();
    expect(verifyTotp(SECRET, totpAt(SECRET, step), { nowMs: START, lastStep: step })).toBeNull();
    expect(verifyTotp(SECRET, '12345', { nowMs: START })).toBeNull();
    expect(verifyTotp(SECRET, `${totpAt(SECRET, step).slice(0, 3)} ${totpAt(SECRET, step).slice(3)}`, { nowMs: START })).toBe(step);
  });

  it('hashes and checks passwords', async () => {
    const hash = await hashPassword(PASSWORD, FAST);
    expect(hash.startsWith('scrypt$1024$8$1$')).toBe(true);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
    expect(await verifyPassword('wrong', hash)).toBe(false);
    expect(await verifyPassword(PASSWORD, 'scrypt$x')).toBe(false);
    expect(await verifyPassword(PASSWORD, 'scrypt$4194304$8$1$AA$AA')).toBe(false);
  });

  it('seals and refuses a changed box', () => {
    const key = Buffer.alloc(32, 7);
    const box = seal(key, 'app-password');
    expect(box).not.toContain('app-password');
    expect(open(key, box)).toBe('app-password');
    expect(() => open(Buffer.alloc(32, 8), box)).toThrow();
    const parts = box.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => open(key, parts.join('.'))).toThrow();
  });

  it('refuses a box whose tag was cut short, or whose IV is not 12 bytes', () => {
    const key = Buffer.alloc(32, 7);
    const [version, iv, tag, data] = seal(key, 'app-password').split('.');
    const tagBytes = Buffer.from(tag, 'base64url');
    expect(tagBytes).toHaveLength(16);
    // GCM checks a shortened tag against the start of the real one: it must not be accepted.
    for (const length of [4, 8, 12, 15]) {
      expect(() => open(key, [version, iv, tagBytes.subarray(0, length).toString('base64url'), data].join('.')), `${length}-byte tag`).toThrow(/Not a sealed value/);
    }
    // A longer tag, another IV length, an extra part: none is what seal writes.
    expect(() => open(key, [version, iv, Buffer.concat([tagBytes, Buffer.alloc(1)]).toString('base64url'), data].join('.'))).toThrow(/Not a sealed value/);
    expect(() => open(key, [version, Buffer.alloc(16, 1).toString('base64url'), tag, data].join('.'))).toThrow(/Not a sealed value/);
    expect(() => open(key, [version, Buffer.from(iv, 'base64url').subarray(0, 8).toString('base64url'), tag, data].join('.'))).toThrow(/Not a sealed value/);
    expect(() => open(key, [version, iv, tag, data, 'x'].join('.'))).toThrow(/Not a sealed value/);
    // The box as written still opens, and an empty plaintext too.
    expect(open(key, [version, iv, tag, data].join('.'))).toBe('app-password');
    expect(open(key, seal(key, ''))).toBe('');
  });

  it('gives auth.json and sessions an integrity check that any change, another key or the other kind breaks', () => {
    const key = Buffer.alloc(32, 7);
    const auth = { username: 'anna', passwordHash: 'scrypt$1$2$3$a$b', totpBox: 'v1.a.b.c', lastTotpStep: 5, recoveryCodes: ['x', 'y'], codeLock: { count: 1, lastAt: 2, until: 0 } };
    const checked = withAuthMac(key, auth);
    expect(checkAuthMac(key, checked)).toBe('ok');
    // The order of the keys in the file does not matter; the values do.
    expect(checkAuthMac(key, JSON.parse(JSON.stringify({ mac: checked.mac, ...auth, username: 'anna' })))).toBe('ok');
    expect(checkAuthMac(key, { ...checked, passwordHash: 'scrypt$1$2$3$a$c' })).toBe('bad');
    expect(checkAuthMac(key, { ...checked, recoveryCodes: ['x', 'y', 'z'] })).toBe('bad');
    expect(checkAuthMac(key, { ...checked, codeLock: { count: 0, lastAt: 2, until: 0 } })).toBe('bad');
    expect(checkAuthMac(key, { ...checked, totpSecret: SECRET })).toBe('bad');
    expect(checkAuthMac(key, { ...checked, mac: 42 })).toBe('bad');
    expect(checkAuthMac(Buffer.alloc(32, 8), checked)).toBe('bad');
    // Written by an older version: no check at all.
    expect(checkAuthMac(key, auth)).toBe('missing');
    expect(checkAuthMac(key, null)).toBe('missing');
    // The same key gives each kind of record its own check: one cannot stand in for the other.
    const session = { id: 's', tokenHash: 'h', created: 1, lastSeen: 1, expires: 9, trusted: true, agent: '', address: '' };
    expect(checkSessionMac(key, withSessionMac(key, session))).toBe('ok');
    expect(checkSessionMac(key, { ...withSessionMac(key, session), expires: 99 })).toBe('bad');
    expect(checkSessionMac(key, { ...session, mac: withAuthMac(key, session).mac })).toBe('bad');
    // The check reveals nothing of the key.
    expect(checked.mac).not.toContain(key.toString('base64url'));
  });

  it('makes readable recovery codes', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    for (const code of codes) expect(code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    expect(normaliseRecoveryCode(' abcd-efgh ')).toBe('ABCDEFGH');
  });
});

// ---- HTTP ----

interface Seen {
  authorization?: string;
  target?: string;
}

let dir: string;
let server: Server;
let base: string;
let clock: number;
let seen: Seen[];
let accepted: boolean;
let recoveryCodes: string[];

async function writeAuth(extra: Record<string, unknown> = {}) {
  recoveryCodes = ['AAAA-BBBB-CCCC', 'DDDD-EEEE-FFFF'];
  await writeFile(
    join(dir, 'auth.json'),
    JSON.stringify({
      username: 'anna',
      passwordHash: await hashPassword(PASSWORD, FAST),
      totpSecret: SECRET,
      lastTotpStep: -1,
      recoveryCodes: recoveryCodes.map((c) => sha256(normaliseRecoveryCode(c))),
      ...extra,
    }),
  );
}

async function start(options: DaybookOptions = {}, env: Record<string, string> = {}) {
  const daybook = createDaybook({
    dataDir: dir,
    env: { DAYBOOK_FASTMAIL_USERNAME: 'me@example.com', DAYBOOK_FASTMAIL_APP_PASSWORD: 'env-app-password', ...env },
    now: () => clock,
    publicHosts: null,
    secureCookies: false,
    attemptGapMs: 0,
    busyGapMs: 0,
    // Padding of failed checks has its own test; the others need not wait for it.
    failedCheckMs: 0,
    trustProxy: 1,
    testCredentials: async () => accepted,
    ...options,
  });
  const proxy = async (req: IncomingMessage, res: ServerResponse) => {
    if ((req.url ?? '').split('?')[0] !== '/dav-proxy') return false;
    seen.push({ authorization: req.headers.authorization, target: req.headers['x-dav-target'] as string | undefined });
    res.statusCode = 207;
    res.end('relayed');
    return true;
  };
  server = createServer(createRequestHandler({ root: dir, proxy, daybook }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return daybook;
}

const code = (offset = 0) => totpAt(SECRET, totpStep(clock) + offset);

async function api(path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string>; ip?: string } = {}) {
  const headers: Record<string, string> = { 'x-daybook-request': '1', 'x-forwarded-for': init.ip ?? '203.0.113.5', ...init.headers };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  const res = await fetch(`${base}/api/daybook/${path}`, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
}

async function signIn(trusted = true, ip?: string) {
  const res = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code(), trusted }, ip });
  expect(res.status).toBe(200);
  clock += 31_000; // the next sign-in needs a fresh code
  return (res.headers.get('set-cookie') ?? '').split(';')[0];
}

async function relay(target: string, init: { cookie?: string; authorization?: string; method?: string } = {}) {
  const headers: Record<string, string> = { 'x-dav-target': target, depth: '0' };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.authorization) headers.authorization = init.authorization;
  const res = await fetch(`${base}/dav-proxy`, { method: init.method ?? 'PROPFIND', headers });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybook-'));
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>Daybook</title>');
  clock = START;
  seen = [];
  accepted = true;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
  await rm(dir, { recursive: true, force: true });
});

describe('before setup', () => {
  it('says so, and the proxy relays nothing', async () => {
    await start();
    expect((await api('session')).json).toEqual({ setup: false, authenticated: false });
    const res = await relay('https://caldav.fastmail.com/dav/', { authorization: 'Basic abc' });
    expect(res.status).toBe(503);
    expect(res.headers.get('x-dav-proxy-error')).toBe('1');
    expect(seen).toEqual([]);
  });
});

describe('sign-in', () => {
  beforeEach(async () => {
    await writeAuth();
    await start();
  });

  it('signs in with password and code, and sets an HttpOnly, SameSite=Strict cookie', async () => {
    const res = await api('login', { method: 'POST', body: { username: 'Anna', password: PASSWORD, code: code(), trusted: true } });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true, trusted: true });
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^daybook=[\w-]{40,};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain(`Max-Age=${30 * 24 * 3600}`);
    const session = await api('session', { cookie: cookie.split(';')[0] });
    expect(session.json).toMatchObject({ setup: true, authenticated: true, username: 'anna', trusted: true });
    // The token itself is never stored, only its hash.
    const stored = await readFile(join(dir, 'sessions.json'), 'utf8');
    expect(stored).not.toContain(cookie.split(';')[0].split('=')[1]);
  });

  it('gives the same answer for a wrong user, password or code', async () => {
    for (const body of [
      { username: 'someone', password: PASSWORD, code: code() },
      { username: 'anna', password: 'wrong password', code: code() },
      { username: 'anna', password: PASSWORD, code: '000000' },
      { username: 'anna', password: PASSWORD },
    ]) {
      const res = await api('login', { method: 'POST', body });
      expect(res.status).toBe(401);
      expect(res.json).toEqual({ error: 'Wrong user name, password or code.', code: 'credentials' });
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('refuses a code that was already used', async () => {
    const body = { username: 'anna', password: PASSWORD, code: code() };
    expect((await api('login', { method: 'POST', body })).status).toBe(200);
    expect((await api('login', { method: 'POST', body })).status).toBe(401);
  });

  it('takes each recovery code once', async () => {
    const body = { username: 'anna', password: PASSWORD, code: recoveryCodes[0].toLowerCase() };
    const first = await api('login', { method: 'POST', body });
    expect(first.status).toBe(200);
    expect(first.json.recoveryCodesLeft).toBe(1);
    expect((await api('login', { method: 'POST', body })).status).toBe(401);
  });

  it('locks an address out after five failures, and only that address', async () => {
    const wrong = { username: 'anna', password: 'nope', code: code() };
    for (let i = 0; i < 5; i++) expect((await api('login', { method: 'POST', body: wrong })).status).toBe(401);
    const locked = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() } });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBe(15 * 60);
    expect((await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() }, ip: '198.51.100.9' })).status).toBe(200);
    clock += 15 * 60 * 1000 + 1000;
    expect((await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() } })).status).toBe(200);
  });

  it('lets one address wait with one sign-in at a time, so a burst cannot get past the lockout', async () => {
    const wrong = { username: 'anna', password: 'nope', code: code() };
    const burst = await Promise.all(Array.from({ length: 15 }, () => api('login', { method: 'POST', body: wrong })));
    const statuses = burst.map((r) => r.status);
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(5);
    expect(statuses.every((s) => s === 401 || s === 503 || s === 429)).toBe(true);
    // Another address is not held up.
    expect((await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() }, ip: '198.51.100.9' })).status).toBe(200);
  });

  it('needs the request header, JSON and the same site for changes', async () => {
    const body = { username: 'anna', password: PASSWORD, code: code() };
    expect((await api('login', { method: 'POST', body, headers: { 'x-daybook-request': '0' } })).status).toBe(403);
    expect((await api('login', { method: 'POST', body, headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await api('login', { method: 'POST', body, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    const form = await fetch(`${base}/api/daybook/login`, { method: 'POST', headers: { 'x-daybook-request': '1', 'content-type': 'text/plain' }, body: JSON.stringify(body) });
    expect(form.status).toBe(415);
  });

  it('ends a "not my device" session after two hours, and keeps renewing a trusted one', async () => {
    const shared = await signIn(false);
    const own = await signIn(true);
    for (let hour = 0; hour < 3; hour++) {
      clock += 60 * 60 * 1000;
      expect((await api('session', { cookie: own })).json.authenticated).toBe(true);
    }
    expect((await api('session', { cookie: shared })).json.authenticated).toBe(false);
    clock += 29 * 24 * 60 * 60 * 1000;
    expect((await api('session', { cookie: own })).json.authenticated).toBe(true);
    clock += 31 * 24 * 60 * 60 * 1000;
    expect((await api('session', { cookie: own })).json.authenticated).toBe(false);
  });

  it('gives a "not my device" sign-in a cookie that ends with the browser', async () => {
    const res = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code(), trusted: false } });
    expect(res.headers.get('set-cookie')).not.toContain('Max-Age');
  });

  it('signs out', async () => {
    const cookie = await signIn();
    const out = await api('logout', { method: 'POST', cookie });
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await api('session', { cookie })).json.authenticated).toBe(false);
  });

  it('takes the cookie back even when the session cannot be struck off', async () => {
    const cookie = await signIn();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // A folder in the way of the new sessions.json: the write fails, as on a full disk.
    await rm(join(dir, 'sessions.json'), { force: true });
    await mkdir(join(dir, 'sessions.json', 'x'), { recursive: true });
    const out = await api('logout', { method: 'POST', cookie });
    expect(out.status).toBe(500);
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('refuses fields that are not text, before they reach the check', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const field of ['username', 'password', 'code']) {
      const res = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code(), [field]: { toString: 1 } } });
      expect([res.status, res.json.code]).toEqual([400, 'bad-field']);
    }
    expect(error).not.toHaveBeenCalled();
  });

  it('writes one line to the log when an address is locked out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 7; i++) await api('login', { method: 'POST', body: { username: 'anna', password: 'wrong', code: code() }, ip: '198.51.100.44' });
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('locked out'));
    expect(lines).toEqual(['daybook: 5 failed sign-ins from 198.51.100.44; it is locked out for 15 minutes']);
  });

  it('lists sessions; only a trusted one may end the others', async () => {
    const own = await signIn(true);
    const shared = await signIn(false);
    const list = await api('sessions', { cookie: own });
    expect(list.json.sessions).toHaveLength(2);
    expect(JSON.stringify(list.json)).not.toContain('tokenHash');
    const ownId = list.json.sessions.find((s: { current: boolean }) => s.current).id;
    expect((await api(`sessions/${ownId}`, { method: 'DELETE', cookie: shared })).status).toBe(403);
    expect((await api('sessions/revoke-others', { method: 'POST', cookie: own })).status).toBe(204);
    expect((await api('session', { cookie: shared })).json.authenticated).toBe(false);
    expect((await api('session', { cookie: own })).json.authenticated).toBe(true);
  });

  it('refuses an older code once a newer one was used (no replay inside the window)', async () => {
    expect((await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() } })).status).toBe(200);
    expect((await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code(-1) }, ip: '198.51.100.9' })).status).toBe(401);
  });
});

const readAuthFile = async () => JSON.parse(await readFile(join(dir, 'auth.json'), 'utf8'));
const MIN = 60 * 1000;

describe('account-wide lock on codes (wrong codes with the right password)', () => {
  beforeEach(async () => {
    await writeAuth();
    await start();
  });

  const wrongCode = (ip: string) => api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: '000000' }, ip });
  const rightCode = (ip: string) => api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() }, ip });

  it('locks one-time codes for the account after five wrong ones, whatever the address', async () => {
    for (let i = 0; i < 5; i++) expect((await wrongCode(`198.51.100.${i + 1}`)).status).toBe(401);
    expect((await readAuthFile()).codeLock).toMatchObject({ count: 5, until: clock + 15 * MIN });
    // A new address with the right password and the right code: the same generic answer, nothing given away.
    const locked = await rightCode('192.0.2.77');
    expect(locked.status).toBe(401);
    expect(locked.json).toEqual({ error: 'Wrong user name, password or code.', code: 'credentials' });
    // Codes that weren't checked while locked don't count.
    expect((await readAuthFile()).codeLock.count).toBe(5);
    clock += 15 * MIN + 1000;
    expect((await rightCode('192.0.2.78')).status).toBe(200);
    expect((await readAuthFile()).codeLock).toBeUndefined();
  });

  it('never trips on wrong passwords, so a stranger cannot lock the owner out', async () => {
    for (let i = 0; i < 12; i++) {
      const res = await api('login', { method: 'POST', body: { username: 'anna', password: 'guess', code: code() }, ip: `198.51.100.${i + 1}` });
      expect(res.status).toBe(401);
    }
    expect((await readAuthFile()).codeLock).toBeUndefined();
    expect((await rightCode('192.0.2.10')).status).toBe(200);
  });

  it('still takes a recovery code while codes are locked, and that ends the lock', async () => {
    for (let i = 0; i < 5; i++) await wrongCode(`198.51.100.${i + 1}`);
    const res = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: recoveryCodes[0] }, ip: '192.0.2.10' });
    expect(res.status).toBe(200);
    expect((await readAuthFile()).codeLock).toBeUndefined();
    clock += 31_000;
    expect((await rightCode('192.0.2.11')).status).toBe(200);
  });

  it('doubles the lock for each further wrong code, and survives a restart', async () => {
    for (let i = 0; i < 5; i++) await wrongCode(`198.51.100.${i + 1}`);
    // A restart (new server, same data folder) keeps the lock.
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await start();
    expect((await rightCode('192.0.2.20')).status).toBe(401);
    clock += 15 * MIN + 1000;
    expect((await wrongCode('192.0.2.21')).status).toBe(401);
    expect((await readAuthFile()).codeLock).toMatchObject({ count: 6, until: clock + 30 * MIN });
    clock += 30 * MIN + 1000;
    expect((await wrongCode('192.0.2.22')).status).toBe(401);
    expect((await readAuthFile()).codeLock.until).toBe(clock + 60 * MIN);
  });

  it('starts the count again after a quiet day', async () => {
    for (let i = 0; i < 4; i++) await wrongCode(`198.51.100.${i + 1}`);
    clock += 24 * 60 * MIN + 1000;
    expect((await wrongCode('198.51.100.9')).status).toBe(401);
    expect((await readAuthFile()).codeLock).toMatchObject({ count: 1, until: 0 });
    expect((await rightCode('198.51.100.10')).status).toBe(200);
  });

  it('still counts and locks, and says nothing about the password, while the disk is full', async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const store = ((await start()) as unknown as { store: { write: (name: string, value: unknown) => Promise<void> } }).store;
    expect((await api('session')).json.setup).toBe(true);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const write = vi.spyOn(store, 'write').mockRejectedValue(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
    for (let i = 0; i < 5; i++) {
      const res = await wrongCode(`198.51.100.${i + 1}`);
      expect([res.status, res.json.code]).toEqual([401, 'credentials']);
    }
    // Space again: the five wrong codes have not been forgotten.
    write.mockRestore();
    expect((await rightCode('192.0.2.77')).status).toBe(401);
    clock += 15 * MIN + 1000;
    expect((await rightCode('192.0.2.78')).status).toBe(200);
  });

  it('counts wrong codes on the Fastmail settings page too', async () => {
    const cookie = await signIn();
    for (let i = 0; i < 5; i++) {
      const res = await api('fastmail', { method: 'PUT', cookie, body: { password: PASSWORD, code: '000000', username: 'me@example.com', appPassword: 'x' }, ip: `198.51.100.${i + 1}` });
      expect(res.status).toBe(401);
    }
    expect((await readAuthFile()).codeLock.count).toBe(5);
  });
});

describe('the sign-in line', () => {
  const wrong = (ip: string) => api('login', { method: 'POST', body: { username: 'anna', password: 'nope', code: '000000' }, ip });

  it('keeps a lane for addresses that signed in before, while strangers fill the line', async () => {
    await writeAuth();
    await start({ attemptGapMs: 300, busyGapMs: 300, maxInLine: 3 });
    await signIn(true, '203.0.113.5');
    let done = 0;
    const strangers = Array.from({ length: 3 }, (_, i) => wrong(`198.51.100.${i + 1}`).then((r) => (done++, r)));
    await new Promise((r) => setTimeout(r, 100));
    // The line for strangers is full...
    expect((await wrong('192.0.2.200')).status).toBe(503);
    // ...but the owner's address goes in its own lane, ahead of them.
    const owner = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() }, ip: '203.0.113.5' });
    expect(owner.status).toBe(200);
    expect(done).toBeLessThan(3);
    const results = await Promise.all(strangers);
    expect(results.every((r) => r.status === 401)).toBe(true);
  });

  it('gives an IPv6 /48 one place among strangers', async () => {
    await writeAuth();
    await start({ attemptGapMs: 300, busyGapMs: 300 });
    const [a, b, c] = await Promise.all([wrong('2001:db8:1:1::5'), wrong('2001:db8:1:2::5'), wrong('2001:db8:2:1::5')]);
    // Two /64s of one /48 share a place; another /48 has its own.
    expect([a.status, b.status].sort()).toEqual([401, 503]);
    expect(c.status).toBe(401);
  });

  it('remembers the last ten addresses that signed in', async () => {
    await writeAuth();
    await start();
    for (let i = 1; i <= 12; i++) await signIn(true, `198.51.100.${i}`);
    const { knownKeys } = await readAuthFile();
    expect(knownKeys).toHaveLength(10);
    expect(knownKeys[0]).toBe('198.51.100.12');
    expect(knownKeys).not.toContain('198.51.100.1');
  });
});

describe('changes made by the command line', () => {
  it('are seen even when the file keeps the same modification time (a disk with coarse timestamps)', async () => {
    await writeAuth();
    await start();
    const cookie = await signIn();
    const file = join(dir, 'sessions.json');
    // Both writes land in one timestamp tick: give the server's file a whole second...
    const tick = Math.floor(Date.now() / 1000) - 60;
    await utimes(file, tick, tick);
    expect((await api('session', { cookie })).json.authenticated).toBe(true);
    // ...then `cli.mjs revoke-sessions` (a new file renamed over it) in the same second.
    await createStore(dir).write('sessions.json', []);
    await utimes(file, tick, tick);
    expect((await stat(file)).mtimeMs).toBe(tick * 1000);
    expect((await api('session', { cookie })).json.authenticated).toBe(false);
    // The server's next save does not bring the revoked session back.
    await signIn(true, '198.51.100.20');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    expect(saved).toHaveLength(1);
    expect((await api('session', { cookie })).json.authenticated).toBe(false);
  });

  it('get a stamp from the store that changes with every write, and is the one write() returns', async () => {
    const store = createStore(dir);
    expect(await store.changedAt('sessions.json')).toBe(0);
    const first = await store.write('sessions.json', [1]);
    expect(await store.changedAt('sessions.json')).toBe(first);
    const st = await stat(join(dir, 'sessions.json'));
    const second = await store.write('sessions.json', [2]);
    await utimes(join(dir, 'sessions.json'), st.atime, st.mtime);
    expect(second).not.toBe(first);
    expect(await store.changedAt('sessions.json')).not.toBe(first);
  });
});

describe('the time a failed sign-in takes', () => {
  // Tried again on a busy machine, which can add more to one of the two than is allowed here; a real difference fails every time.
  it('is the same whether or not the password was right, though only the right one writes the code count', { retry: 2 }, async () => {
    await writeAuth();
    const daybook = await start({ failedCheckMs: 400 });
    // auth.json is read (and its secret sealed) before anything is timed.
    expect((await api('session')).json.setup).toBe(true);
    // A slow disk: the write that only a right password causes takes 150 ms.
    const store = (daybook as unknown as { store: { write: (name: string, value: unknown) => Promise<void> } }).store;
    const write = store.write;
    store.write = async (name, value) => {
      if (name === 'auth.json') await new Promise((r) => setTimeout(r, 150));
      return write(name, value);
    };
    const timed = async (password: string, ip: string) => {
      const t = performance.now();
      const res = await api('login', { method: 'POST', body: { username: 'anna', password, code: '000000' }, ip });
      return { status: res.status, ms: performance.now() - t };
    };
    const wrongPassword = await timed('nope', '198.51.100.1');
    const wrongCode = await timed(PASSWORD, '198.51.100.2');
    expect([wrongPassword.status, wrongCode.status]).toEqual([401, 401]);
    expect((await readAuthFile()).codeLock.count).toBe(1);
    // Both padded to the same 400 ms from the start of the check, not 400 ms on top of the write.
    expect(wrongPassword.ms).toBeGreaterThanOrEqual(390);
    expect(wrongCode.ms).toBeGreaterThanOrEqual(390);
    expect(Math.abs(wrongCode.ms - wrongPassword.ms)).toBeLessThan(120);
  });
});

describe('the address a sign-in counts against', () => {
  const wrong = (headers: Record<string, string>, ip: string) => api('login', { method: 'POST', body: { username: 'anna', password: 'nope', code: '000000' }, headers, ip });
  const right = (headers: Record<string, string>, ip: string) => api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() }, headers, ip });

  it('ignores X-Forwarded-For from a peer that is not a listed proxy, so a fresh forged address per try gets past nothing', async () => {
    await writeAuth();
    // The test client (127.0.0.1) is not the listed proxy.
    await start({ trustedProxies: '192.0.2.1' });
    for (let i = 1; i <= 5; i++) expect((await wrong({}, `198.51.100.${i}`)).status).toBe(401);
    const sixth = await right({}, '198.51.100.99');
    expect(sixth.status).toBe(429);
    const { knownKeys } = await readAuthFile();
    expect(knownKeys).toBeUndefined();
  });

  it('takes the visitor from CF-Connecting-IP of a listed proxy: a forged X-Forwarded-For cannot lock the owner out', async () => {
    await writeAuth();
    await start({ trustedProxies: '127.0.0.1', clientIpHeader: 'cf-connecting-ip' });
    // The attacker names the owner's address in X-Forwarded-For; Cloudflare's header says who it really is.
    for (let i = 0; i < 5; i++) expect((await wrong({ 'cf-connecting-ip': '198.51.100.7' }, '203.0.113.5')).status).toBe(401);
    expect((await wrong({ 'cf-connecting-ip': '198.51.100.7' }, '203.0.113.5')).status).toBe(429);
    const owner = await right({ 'cf-connecting-ip': '203.0.113.5' }, '198.51.100.7');
    expect(owner.status).toBe(200);
    expect((await readAuthFile()).knownKeys).toEqual(['203.0.113.5']);
  });
});

describe('the longest a session lasts (DAYBOOK_SESSION_MAX_DAYS)', () => {
  const DAY = 24 * 60 * MIN;

  it('ends a trusted session 90 days after sign-in, however often it is used', async () => {
    await writeAuth();
    await start();
    const signedInAt = clock;
    const own = await signIn(true);
    for (let day = 20; day <= 80; day += 20) {
      clock = signedInAt + day * DAY;
      const res = await api('session', { cookie: own });
      expect(res.json.authenticated).toBe(true);
      expect(res.json.expires).toBe(Math.min(clock + 30 * DAY, signedInAt + 90 * DAY));
      // The cookie follows the renewal.
      expect(res.headers.get('set-cookie')).toContain(`Max-Age=${Math.floor((res.json.expires - clock) / 1000)}`);
    }
    clock = signedInAt + 90 * DAY + 1000;
    expect((await api('session', { cookie: own })).json.authenticated).toBe(false);
  });

  it('can be set shorter', async () => {
    await writeAuth();
    await start({}, { DAYBOOK_SESSION_MAX_DAYS: '1' });
    const res = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code(), trusted: true } });
    expect(res.headers.get('set-cookie')).toContain(`Max-Age=${24 * 3600}`);
    const own = (res.headers.get('set-cookie') ?? '').split(';')[0];
    for (let hour = 0; hour < 23; hour++) {
      clock += 60 * MIN;
      expect((await api('session', { cookie: own })).json.authenticated).toBe(true);
    }
    clock += 61 * MIN;
    expect((await api('session', { cookie: own })).json.authenticated).toBe(false);
  });

  it('keeps sessions saved before the upgrade working', async () => {
    await writeAuth();
    const token = 'a'.repeat(43);
    await writeFile(
      join(dir, 'sessions.json'),
      JSON.stringify([{ id: 'old', tokenHash: sha256(token), created: clock - 5 * DAY, lastSeen: clock - 2 * DAY, expires: clock + 28 * DAY, trusted: true, agent: 'x', address: '203.0.113.5' }]),
    );
    await start();
    expect((await api('session', { cookie: `daybook=${token}` })).json).toMatchObject({ authenticated: true, sessionId: 'old' });
  });
});

describe('the proxy guard', () => {
  beforeEach(async () => {
    await writeAuth();
  });

  it('relays nothing without a session', async () => {
    await start();
    const res = await relay('https://caldav.fastmail.com/dav/', { authorization: 'Basic dXNlcjpwdw==' });
    expect(res.status).toBe(401);
    expect(res.json.code).toBe('daybook-signin');
    expect(seen).toEqual([]);
  });

  it('adds the stored Fastmail login and drops whatever the browser sent', async () => {
    await start();
    const cookie = await signIn();
    const res = await relay('https://caldav.fastmail.com/dav/calendars/user/me@example.com/', { cookie, authorization: 'Basic YnJvd3Nlcjpzb21ldGhpbmc=' });
    expect(res.status).toBe(207);
    expect(seen).toHaveLength(1);
    expect(seen[0].authorization).toBe(`Basic ${Buffer.from('me@example.com:env-app-password').toString('base64')}`);
  });

  it('adds the same login for Fastmail contacts (CardDAV), and only over https', async () => {
    await start();
    const cookie = await signIn();
    await relay('https://carddav.fastmail.com/dav/addressbooks/user/me@example.com/', { cookie, authorization: 'Basic eDp5' });
    expect(seen.at(-1)?.authorization).toBe(`Basic ${Buffer.from('me@example.com:env-app-password').toString('base64')}`);
    expect((await relay('http://carddav.fastmail.com/dav/', { cookie })).status).toBe(403);
  });

  it('never sends the Fastmail login anywhere else', async () => {
    await start({ feedHosts: ['calendar.example.org'] });
    const cookie = await signIn();
    for (const target of ['https://evil.example/dav/', 'http://caldav.fastmail.com/dav/', 'https://caldav.fastmail.com:8443/dav/', 'https://caldav.fastmail.com.evil.example/']) {
      const res = await relay(target, { cookie });
      expect(res.status, target).toBe(403);
    }
    const feed = await relay('https://calendar.example.org/holidays.ics', { cookie, method: 'GET', authorization: 'Basic c29tZTpvbmU=' });
    expect(feed.status).toBe(207);
    expect(seen).toEqual([{ authorization: undefined, target: 'https://calendar.example.org/holidays.ics' }]);
    for (const method of ['PROPFIND', 'PUT', 'DELETE']) {
      const write = await relay('https://calendar.example.org/holidays.ics', { cookie, method });
      expect(write.status, method).toBe(403);
      expect(write.json.code).toBe('daybook-method');
    }
  });

  it('with "*", reads feeds from any host, without credentials, and writes to none', async () => {
    await start({ feedHosts: ['*'] });
    const cookie = await signIn();
    const feed = await relay('https://feeds.example.net/team.ics', { cookie, method: 'GET', authorization: 'Basic c29tZTpvbmU=' });
    expect(feed.status).toBe(207);
    expect(seen).toEqual([{ authorization: undefined, target: 'https://feeds.example.net/team.ics' }]);
    for (const method of ['PROPFIND', 'PUT', 'DELETE', 'REPORT']) {
      const res = await relay('https://feeds.example.net/team.ics', { cookie, method });
      expect(res.status, method).toBe(403);
      expect(res.json.code).toBe('daybook-method');
    }
    // Still signed-in only, and Fastmail's login only for Fastmail.
    expect((await relay('https://feeds.example.net/team.ics', { method: 'GET' })).status).toBe(401);
    expect((await relay('https://caldav.fastmail.com.evil.example/', { cookie, method: 'GET' })).status).toBe(207);
    expect(seen.at(-1)?.authorization).toBeUndefined();
  });

  it('relays to Fastmail only when no feed hosts are set', async () => {
    await start();
    const cookie = await signIn();
    const res = await relay('https://calendar.example.org/holidays.ics', { cookie });
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('daybook-host');
    expect(seen).toEqual([]);
  });

  it('says so, and logs a hint, when the saved Fastmail password does not open with the key', async () => {
    await writeFile(join(dir, 'fastmail.json'), JSON.stringify({ username: 'me@example.com', box: seal(Buffer.alloc(32, 1), 'saved-app-password'), setAt: START }));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await start({}, { DAYBOOK_FASTMAIL_USERNAME: '', DAYBOOK_FASTMAIL_APP_PASSWORD: '', DAYBOOK_ENCRYPTION_KEY: Buffer.alloc(32, 2).toString('hex') });
    const cookie = await signIn();
    const res = await relay('https://caldav.fastmail.com/dav/', { cookie });
    expect(res.status).toBe(503);
    expect(res.json.code).toBe('daybook-fastmail');
    expect(logged.mock.calls.flat().join(' ')).toContain('does not open with the configured key');
    logged.mockRestore();
  });

  it('reads the app password from DAYBOOK_FASTMAIL_APP_PASSWORD_FILE (a Docker secret), the variable first', async () => {
    const file = join(dir, 'fastmail-secret.txt');
    await writeFile(file, 'file-app-password\n');
    const fromFile = createDaybook({ dataDir: dir, env: { DAYBOOK_FASTMAIL_USERNAME: 'me@example.com', DAYBOOK_FASTMAIL_APP_PASSWORD_FILE: file } });
    expect(await fromFile.fastmailCredentials()).toEqual({ username: 'me@example.com', password: 'file-app-password', setAt: null, source: 'environment' });
    const both = createDaybook({ dataDir: dir, env: { DAYBOOK_FASTMAIL_USERNAME: 'me@example.com', DAYBOOK_FASTMAIL_APP_PASSWORD: 'env-app-password', DAYBOOK_FASTMAIL_APP_PASSWORD_FILE: file } });
    expect((await both.fastmailCredentials())?.password).toBe('env-app-password');
    // Through the proxy, as the login it adds.
    await start({}, { DAYBOOK_FASTMAIL_APP_PASSWORD: '', DAYBOOK_FASTMAIL_APP_PASSWORD_FILE: file });
    const cookie = await signIn();
    await relay('https://caldav.fastmail.com/dav/', { cookie });
    expect(seen.at(-1)?.authorization).toBe(`Basic ${Buffer.from('me@example.com:file-app-password').toString('base64')}`);
    expect((await api('fastmail', { cookie })).json).toMatchObject({ source: 'environment', environment: true });
  });

  it('stops the start when DAYBOOK_FASTMAIL_APP_PASSWORD_FILE cannot be read', () => {
    expect(() => createDaybook({ dataDir: dir, env: { DAYBOOK_FASTMAIL_USERNAME: 'me@example.com', DAYBOOK_FASTMAIL_APP_PASSWORD_FILE: join(dir, 'missing.txt') } })).toThrow(/DAYBOOK_FASTMAIL_APP_PASSWORD_FILE is set but .* cannot be read/);
  });

  it('says so when no Fastmail login is set', async () => {
    await start({}, { DAYBOOK_FASTMAIL_USERNAME: '', DAYBOOK_FASTMAIL_APP_PASSWORD: '' });
    const cookie = await signIn();
    const res = await relay('https://caldav.fastmail.com/dav/', { cookie });
    expect(res.status).toBe(503);
    expect(res.json.code).toBe('daybook-fastmail');
  });
});

describe('the Fastmail settings page', () => {
  beforeEach(async () => {
    await writeAuth();
    await start();
  });

  const change = (cookie: string, extra: Record<string, unknown> = {}) =>
    api('fastmail', { method: 'PUT', cookie, body: { password: PASSWORD, code: code(), username: 'me@example.com', appPassword: 'new-app-password', ...extra } });

  it('shows where the login comes from, never the password', async () => {
    const cookie = await signIn();
    const res = await api('fastmail', { cookie });
    expect(res.json).toEqual({ origin: 'https://caldav.fastmail.com', carddavOrigin: 'https://carddav.fastmail.com', source: 'environment', username: 'me@example.com', setAt: null, environment: true });
  });

  it('needs a trusted session and a fresh password + code', async () => {
    const shared = await signIn(false);
    expect((await change(shared)).status).toBe(403);
    const own = await signIn(true);
    expect((await change(own, { code: '000000' })).status).toBe(401);
    expect((await change(own, { password: 'wrong' })).status).toBe(401);
  });

  it('saves nothing that Fastmail refuses', async () => {
    const cookie = await signIn();
    accepted = false;
    const res = await change(cookie);
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('fastmail-rejected');
    expect((await api('fastmail', { cookie })).json.source).toBe('environment');
  });

  it('seals a new app password, which then wins over the environment', async () => {
    const cookie = await signIn();
    const res = await change(cookie);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ source: 'settings', username: 'me@example.com' });
    expect(await readFile(join(dir, 'fastmail.json'), 'utf8')).not.toContain('new-app-password');
    await relay('https://caldav.fastmail.com/dav/', { cookie });
    expect(seen.at(-1)?.authorization).toBe(`Basic ${Buffer.from('me@example.com:new-app-password').toString('base64')}`);
    clock += 31_000;
    const removed = await api('fastmail', { method: 'DELETE', cookie, body: { password: PASSWORD, code: code() } });
    expect(removed.json.source).toBe('environment');
  });
});

describe('cookies in "auto" mode', () => {
  it('are Secure behind an HTTPS reverse proxy and plain on the LAN', async () => {
    await writeAuth();
    await start({ secureCookies: undefined, trustedProxies: '127.0.0.1' }, { DAYBOOK_COOKIE_SECURE: 'auto' });
    const viaTunnel = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() }, headers: { 'x-forwarded-proto': 'https' } });
    expect(viaTunnel.headers.get('set-cookie')).toMatch(/^__Host-daybook=.*Secure/);
    clock += 31_000;
    const onLan = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() } });
    const cookie = onLan.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^daybook=/);
    expect(cookie).not.toContain('Secure');
    // Each cookie belongs to its own way in.
    expect((await api('session', { cookie: cookie.split(';')[0] })).json.authenticated).toBe(true);
    expect((await api('session', { cookie: cookie.split(';')[0], headers: { 'x-forwarded-proto': 'https' } })).json.authenticated).toBe(false);
  });

  it('ignores X-Forwarded-Proto when CALENDAR_TRUSTED_PROXIES is empty', async () => {
    await writeAuth();
    await start({ secureCookies: undefined, trustedProxies: '' }, { DAYBOOK_COOKIE_SECURE: 'auto' });
    const spoofed = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() }, headers: { 'x-forwarded-proto': 'https' } });
    expect(spoofed.status).toBe(200);
    expect(spoofed.headers.get('set-cookie')).toMatch(/^daybook=/);
    expect(spoofed.headers.get('set-cookie')).not.toContain('Secure');
  });
});

describe('cookies in "auto" mode with a list of trusted proxies', () => {
  it('believe X-Forwarded-Proto only from a listed proxy', async () => {
    await writeAuth();
    await start({ secureCookies: undefined, trustedProxies: '10.0.0.0/8' }, { DAYBOOK_COOKIE_SECURE: 'auto' });
    const direct = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() }, headers: { 'x-forwarded-proto': 'https' } });
    expect(direct.status).toBe(200);
    expect(direct.headers.get('set-cookie')).toMatch(/^daybook=/);
    expect(direct.headers.get('set-cookie')).not.toContain('Secure');
  });

  it('do so from the listed proxy', async () => {
    await writeAuth();
    await start({ secureCookies: undefined, trustedProxies: '127.0.0.1' }, { DAYBOOK_COOKIE_SECURE: 'auto' });
    const viaProxy = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() }, headers: { 'x-forwarded-proto': 'https' } });
    expect(viaProxy.headers.get('set-cookie')).toMatch(/^__Host-daybook=.*Secure/);
  });
});

describe('cookies over HTTPS', () => {
  it('use the __Host- prefix and Secure', async () => {
    await writeAuth();
    await start({ secureCookies: true });
    const res = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() } });
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^__Host-daybook=/);
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Domain');
  });
});

describe('address search for the Where field', () => {
  const PANERA = {
    features: [
      { properties: { name: 'Corner Cafe', housenumber: '456', street: 'Oak Avenue', city: 'Riverdale', state: 'New York', postcode: '10471' }, geometry: { coordinates: [-73.91, 40.9] } },
      { properties: { housenumber: '12', street: 'Main Street', city: 'Atlanta', state: 'Georgia' }, geometry: { coordinates: [-84.39, 33.75] } },
      { properties: {}, geometry: {} },
    ],
  };

  it('turns Photon answers into names and drivable addresses', async () => {
    const { placesFrom } = await import('./daybook.mjs');
    expect(placesFrom(PANERA)).toEqual([
      { name: 'Corner Cafe', address: '456 Oak Avenue, Riverdale, New York 10471', label: 'Corner Cafe, 456 Oak Avenue, Riverdale, New York 10471', lat: 40.9, lon: -73.91 },
      { name: '', address: '12 Main Street, Atlanta, Georgia', label: '12 Main Street, Atlanta, Georgia', lat: 33.75, lon: -84.39 },
    ]);
    expect(placesFrom(null)).toEqual([]);
    // A place that is no more than its name, a country or a lake: no comma after it.
    expect(placesFrom({ features: [{ properties: { name: 'France', country: 'France' } }] })[0].label).toBe('France');
  });

  it('takes a search cut in the middle of an emoji', async () => {
    await writeAuth();
    const asked: string[] = [];
    await start({ fetchPlaces: async (url) => (asked.push(url), PANERA) });
    const cookie = await signIn();
    expect((await api(`places?q=${encodeURIComponent(`${'a'.repeat(199)}🎄`)}`, { cookie })).status).toBe(200);
    expect(asked).toHaveLength(1);
  });

  it('searches through the server for a signed-in session only, and caches', async () => {
    await writeAuth();
    const asked: string[] = [];
    await start({ fetchPlaces: async (url) => (asked.push(url), PANERA) });
    expect((await api('places?q=corner')).status).toBe(401);
    const cookie = await signIn();
    const res = await api('places?q=corner%20cafe&lat=40.9&lon=-73.9', { cookie });
    expect(res.status).toBe(200);
    expect(res.json.places[0].label).toContain('Corner Cafe');
    expect(asked[0]).toBe('https://photon.komoot.io/api/?q=corner%20cafe&limit=6&lang=en&lat=40.90&lon=-73.90');
    await api('places?q=corner%20cafe&lat=40.9&lon=-73.9', { cookie });
    expect(asked).toHaveLength(1);
    expect((await api('places?q=co', { cookie })).json).toEqual({ places: [] });
  });

  it('adds no location bias when the search sends no coordinates', async () => {
    await writeAuth();
    const asked: string[] = [];
    await start({ fetchPlaces: async (url) => (asked.push(url), PANERA) });
    const cookie = await signIn();
    await api('places?q=tampa', { cookie });
    await api('places?q=tampa%20fl&lat=&lon=', { cookie });
    await api('places?q=tampa%20bay&lat=27.9&lon=0', { cookie });
    expect(asked[0]).toBe('https://photon.komoot.io/api/?q=tampa&limit=6&lang=en');
    expect(asked[1]).toBe('https://photon.komoot.io/api/?q=tampa%20fl&limit=6&lang=en');
    // A real longitude of 0 is still a coordinate.
    expect(asked[2]).toContain('&lat=27.90&lon=0.00');
  });

  it('finds exact US addresses through the Census geocoder for searches with a house number', async () => {
    const { censusFrom } = await import('./daybook.mjs');
    const CENSUS = { result: { addressMatches: [{ matchedAddress: '123 W MAIN ST, SPRINGFIELD, IL, 62701', coordinates: { x: -89.65, y: 39.8 } }] } };
    expect(censusFrom(CENSUS)).toEqual([{ name: '', address: '123 W Main St, Springfield, IL 62701', label: '123 W Main St, Springfield, IL 62701', lat: 39.8, lon: -89.65, exact: true }]);
    await writeAuth();
    const asked: string[] = [];
    await start({ fetchPlaces: async (url) => (asked.push(url), CENSUS) });
    const cookie = await signIn();
    expect((await api('places?q=123%20w%20main&source=census')).status).toBe(401);
    const res = await api('places?q=123%20w%20main&source=census', { cookie });
    expect(res.json.places[0].label).toBe('123 W Main St, Springfield, IL 62701');
    expect(asked[0]).toBe('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=123%20w%20main&benchmark=Public_AR_Current&format=json');
    // Not an address with a number: the geocoder is not asked.
    expect((await api('places?q=panera&source=census', { cookie })).json).toEqual({ places: [] });
    expect(asked).toHaveLength(1);
  });

  it('follows no redirect, which could point into the server’s own network', async () => {
    const { fetchJsonCapped } = await import('./daybook.mjs');
    let inside = 0;
    const lan = createServer((req, res) => {
      if (req.url === '/inside') inside++;
      res.writeHead(req.url === '/inside' ? 200 : 302, { location: '/inside', 'content-type': 'application/json' });
      res.end('{}');
    });
    await new Promise<void>((resolve) => lan.listen(0, '127.0.0.1', resolve));
    try {
      const at = `http://127.0.0.1:${(lan.address() as AddressInfo).port}`;
      await expect(fetchJsonCapped(`${at}/out`)).rejects.toThrow();
      expect(inside).toBe(0);
      await expect(fetchJsonCapped(`${at}/inside`)).resolves.toEqual({});
    } finally {
      await new Promise<void>((resolve) => lan.close(() => resolve()));
    }
  });

  it('says so when the search is out of reach or switched off', async () => {
    await writeAuth();
    await start({ fetchPlaces: async () => Promise.reject(new Error('down')) });
    const cookie = await signIn();
    expect((await api('places?q=anything', { cookie })).json.code).toBe('places-unreachable');
  });
});

describe('weather for the day headings', () => {
  const FORECAST = { daily: { time: ['2026-11-09', '2026-11-10', 'bad'], weather_code: [3, 61, 0], temperature_2m_max: [15.24, 16.6, 1], temperature_2m_min: [8.1, null, 0] } };

  it('turns Open-Meteo answers into short records and leaves out what is malformed', async () => {
    const { weatherFrom } = await import('./daybook.mjs');
    expect(weatherFrom(FORECAST)).toEqual([{ date: '2026-11-09', code: 3, hi: 15.2, lo: 8.1 }]);
    expect(weatherFrom({ daily: { time: ['2026-11-09'], weather_code: [500], temperature_2m_max: [1], temperature_2m_min: [0] } })).toEqual([{ date: '2026-11-09', code: -1, hi: 1, lo: 0 }]);
    expect(weatherFrom(null)).toEqual([]);
  });

  it('needs a session and the request header, sends only rounded coordinates to the fixed host, and caches for 3 hours', async () => {
    await writeAuth();
    const asked: string[] = [];
    await start({ fetchPlaces: async (url) => (asked.push(url), FORECAST) });
    expect((await api('weather?lat=33.84&lon=-84.25')).status).toBe(401);
    const cookie = await signIn();
    expect((await api('weather?lat=33.84&lon=-84.25', { cookie, headers: { 'x-daybook-request': '0' } })).status).toBe(403);
    const res = await api('weather?lat=33.8467&lon=-84.2571', { cookie });
    expect(res.status).toBe(200);
    expect(res.json.days).toEqual([{ date: '2026-11-09', code: 3, hi: 15.2, lo: 8.1 }]);
    expect(asked).toEqual(['https://api.open-meteo.com/v1/forecast?latitude=33.85&longitude=-84.26&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&past_days=7&forecast_days=14']);
    // The same town again, a different house in it: served from the cache.
    await api('weather?lat=33.8501&lon=-84.2599', { cookie });
    expect(asked).toHaveLength(1);
    clock += 3 * 3600_000 + 1000;
    await api('weather?lat=33.85&lon=-84.26', { cookie });
    expect(asked).toHaveLength(2);
  });

  it('refuses positions that are not coordinates, and no one can choose the host', async () => {
    await writeAuth();
    const asked: string[] = [];
    await start({ fetchPlaces: async (url) => (asked.push(url), FORECAST) });
    const cookie = await signIn();
    for (const q of ['', 'lat=abc&lon=1', 'lat=95&lon=1', 'lat=1&lon=181', 'lat=1', 'lat=%20&lon=%20', 'lat=1&lon=%20', 'lat=1&lon=2&url=https://evil.example/']) {
      const res = await api(`weather?${q}`, { cookie });
      if (q.endsWith('evil.example/')) expect(res.status).toBe(200);
      else expect(res.status).toBe(400);
    }
    expect(asked.every((u) => u.startsWith('https://api.open-meteo.com/v1/forecast?latitude=1.00&longitude=2.00'))).toBe(true);
  });

  it('limits a session to 20 requests a minute', async () => {
    await writeAuth();
    let n = 0;
    await start({ fetchPlaces: async () => (n++, FORECAST) });
    const cookie = await signIn();
    for (let i = 0; i < 20; i++) expect((await api(`weather?lat=${i}&lon=1`, { cookie })).status).toBe(200);
    expect((await api('weather?lat=40&lon=1', { cookie })).status).toBe(429);
    expect(n).toBe(20);
  });

  it('says so when the service is out of reach', async () => {
    await writeAuth();
    await start({ fetchPlaces: async () => Promise.reject(new Error('down')) });
    const cookie = await signIn();
    const res = await api('weather?lat=1&lon=2', { cookie });
    expect(res.status).toBe(502);
    expect(res.json.code).toBe('weather-unreachable');
  });

  it('is switched off with DAYBOOK_WEATHER_URL=off', async () => {
    await writeAuth();
    await start({}, { DAYBOOK_WEATHER_URL: 'off' });
    const cookie = await signIn();
    expect((await api('weather?lat=1&lon=2', { cookie })).json.code).toBe('off');
  });
});

describe('hardening from the security pass', () => {
  it('turns a foreign host name away at the relay before anything else', async () => {
    await writeAuth();
    await start({ publicHosts: ['calendar.ncbudd.org'] });
    const res = await fetch(`${base}/dav-proxy`, { method: 'PROPFIND', headers: { 'x-dav-target': 'https://caldav.fastmail.com/dav/', 'x-forwarded-host': 'evil.example' } });
    // 127.0.0.1 is an IP address, which is allowed; the guard reads the Host header the server got.
    expect([401, 421]).toContain(res.status);
  });

  it('answers 421 to a foreign Host header, before any sign-in check', async () => {
    await writeAuth();
    await start({ publicHosts: ['calendar.ncbudd.org'] });
    const port = Number(new URL(base).port);
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path: '/dav-proxy', method: 'PROPFIND', headers: { host: 'evil.example', 'x-dav-target': 'https://caldav.fastmail.com/dav/' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(421);
  });

  it('lets Daybook pages connect only to their own server', async () => {
    const { securityHeaders, contentSecurityPolicy } = await import('../securityHeaders.mjs');
    expect(securityHeaders({ connect: "'self'" })['content-security-policy']).toContain("connect-src 'self';");
    expect(contentSecurityPolicy()).toContain("connect-src 'self' https: http:");
  });
});

describe('tunnel only (DAYBOOK_TUNNEL_ONLY)', () => {
  const fakeReq = (address: string, url = '/', method = 'GET', headers: Record<string, string> = {}) =>
    ({ socket: { remoteAddress: address }, url, method, headers }) as unknown as IncomingMessage;
  const fakeRes = () => {
    const out: { status?: number; headers?: Record<string, unknown>; body?: string } = {};
    const res = {
      statusCode: 200,
      setHeader: () => {},
      writeHead(status: number, headers: Record<string, unknown>) {
        out.status = status;
        out.headers = headers;
        return res;
      },
      end(body?: string) {
        out.status ??= res.statusCode;
        out.body = body;
      },
    };
    return { res: res as unknown as ServerResponse, out };
  };
  const make = () => createDaybook({ dataDir: tmpdir(), env: {}, tunnelOnly: true, trustedProxies: '172.16.0.0/12', publicUrl: 'https://calendar.example.org' });

  it('sends a direct visit on the LAN to the public address, and answers the tunnel and the health check', () => {
    const daybook = make();
    const lan = fakeRes();
    expect(daybook.redirectDirect(fakeReq('192.168.1.40', '/week?x=1'), lan.res)).toBe(true);
    expect(lan.out.status).toBe(308);
    expect(lan.out.headers?.location).toBe('https://calendar.example.org/week?x=1');
    expect(daybook.redirectDirect(fakeReq('::ffff:172.17.0.5'), fakeRes().res)).toBe(false);
    expect(daybook.redirectDirect(fakeReq('127.0.0.1'), fakeRes().res)).toBe(false);
  });

  it('never redirects to another host, and refuses changes from the LAN', () => {
    const daybook = make();
    const odd = fakeRes();
    daybook.redirectDirect(fakeReq('192.168.1.40', '//evil.example/x'), odd.res);
    expect(odd.out.headers?.location).toBe('https://calendar.example.org/');
    const post = fakeRes();
    expect(daybook.redirectDirect(fakeReq('192.168.1.40', '/api/daybook/login', 'POST'), post.res)).toBe(true);
    expect(post.out.status).toBe(403);
  });

  it('needs the list of proxies and an https public address', () => {
    expect(() => createDaybook({ dataDir: tmpdir(), env: {}, tunnelOnly: true, publicUrl: 'https://calendar.example.org' })).toThrow();
    expect(() => createDaybook({ dataDir: tmpdir(), env: {}, tunnelOnly: true, trustedProxies: '172.16.0.0/12', publicUrl: 'http://calendar.example.org' })).toThrow();
  });
});

describe('audit hardening fixes', () => {
  it('serialises concurrent session revocation with trusted session renewal', async () => {
    await writeAuth();
    await start();
    const first = await signIn(true);
    clock += 31_000;
    const second = await signIn(true);
    // Advance past RENEW_EVERY_MS so `first` triggers a renewal write when authenticated.
    clock += 2 * 60 * 60 * 1000;
    const [renew, revoke] = await Promise.all([
      api('session', { cookie: first }),
      api('sessions/revoke-others', { method: 'POST', cookie: second }),
    ]);
    expect(revoke.status).toBe(204);
    expect(renew.status).toBe(200);
    // After both complete, `first` must remain revoked and never resurrected.
    expect((await api('session', { cookie: first })).json.authenticated).toBe(false);
    expect((await api('session', { cookie: second })).json.authenticated).toBe(true);
  });

  it('rejects sessions created before auth.json revokedBefore', async () => {
    await writeAuth();
    await start();
    const oldCookie = await signIn(true);
    expect((await api('session', { cookie: oldCookie })).json.authenticated).toBe(true);
    clock += 60_000;
    const key = await readFile(join(dir, 'secret.key'));
    const auth = JSON.parse(await readFile(join(dir, 'auth.json'), 'utf8'));
    await writeFile(join(dir, 'auth.json'), JSON.stringify(withAuthMac(key, { ...auth, revokedBefore: clock })));
    expect((await api('session', { cookie: oldCookie })).json.authenticated).toBe(false);
    // A new session created at or after revokedBefore works.
    const freshCookie = await signIn(true);
    expect((await api('session', { cookie: freshCookie })).json.authenticated).toBe(true);
  });

  it('trusts x-forwarded-host in isCrossSite only from a listed trusted proxy', async () => {
    await writeAuth();
    await start({ trustedProxies: '' });
    const untrusted = await api('session', { headers: { origin: 'https://calendar.example.org', 'x-forwarded-host': 'calendar.example.org' } });
    expect(untrusted.status).toBe(403);
    expect(untrusted.json.code).toBe('cross-site');

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await start({ trustedProxies: '127.0.0.1' });
    const trusted = await api('session', { headers: { origin: 'https://calendar.example.org', 'x-forwarded-host': 'calendar.example.org' } });
    expect(trusted.status).toBe(200);
  });

  it('validates CALENDAR_TRUSTED_PROXIES and upstream URLs eagerly at startup', () => {
    expect(() => createDaybook({ dataDir: tmpdir(), env: {}, trustedProxies: '10.0.0.0/33' })).toThrow(/prefix/i);
    expect(() => createDaybook({ dataDir: tmpdir(), env: {}, trustedProxies: '::1/129' })).toThrow(/prefix/i);
    expect(() => createDaybook({ dataDir: tmpdir(), env: {}, trustedProxies: 'not-an-ip' })).toThrow(/not an address/i);
    expect(() => createDaybook({ dataDir: tmpdir(), env: {}, placesUrl: 'http://photon.komoot.io/api/' })).toThrow(/DAYBOOK_PLACES_URL/);
    expect(() => createDaybook({ dataDir: tmpdir(), env: {}, addressUrl: 'ftp://example.org/geo' })).toThrow(/DAYBOOK_ADDRESS_URL/);
    expect(() => createDaybook({ dataDir: tmpdir(), env: {}, weatherUrl: 'http://api.open-meteo.com/v1/forecast' })).toThrow(/DAYBOOK_WEATHER_URL/);
    expect(() => createDaybook({ dataDir: tmpdir(), env: {}, placesUrl: 'off', addressUrl: 'off', weatherUrl: 'off' })).not.toThrow();
  });

  it('resets IP lockout backoff after 24 hours of quiet', async () => {
    await writeAuth();
    await start();
    // Trigger first lockout (15m).
    for (let i = 0; i < 5; i++) {
      await api('login', { method: 'POST', body: { username: 'anna', password: 'wrong', code: '000000' } });
    }
    const firstLock = await api('login', { method: 'POST', body: { username: 'anna', password: 'wrong', code: '000000' } });
    expect(firstLock.status).toBe(429);
    expect(Number(firstLock.headers.get('retry-after'))).toBeLessThanOrEqual(15 * 60);
    // Wait more than 24h after the lockout expired, then trigger another lockout.
    clock += 25 * 60 * 60 * 1000;
    for (let i = 0; i < 5; i++) {
      await api('login', { method: 'POST', body: { username: 'anna', password: 'wrong', code: '000000' } });
    }
    const afterQuiet = await api('login', { method: 'POST', body: { username: 'anna', password: 'wrong', code: '000000' } });
    expect(afterQuiet.status).toBe(429);
    // Backoff was reset to 15m (900s), not doubled to 30m (1800s).
    expect(Number(afterQuiet.headers.get('retry-after'))).toBeLessThanOrEqual(15 * 60);
  });

  it('logs Fastmail decryption failure only once per file version', async () => {
    await writeAuth();
    await start();
    const cookie = await signIn();
    await writeFile(join(dir, 'fastmail.json'), JSON.stringify({ username: 'me@example.com', box: 'bad-box', setAt: clock }));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await relay('https://caldav.fastmail.com/dav/', { cookie })).status).toBe(503);
      expect((await relay('https://caldav.fastmail.com/dav/', { cookie })).status).toBe(503);
      expect(errSpy).toHaveBeenCalledTimes(1);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('does not cache empty Census results when fetchPlaces throws', async () => {
    await writeAuth();
    let calls = 0;
    const fetchPlaces = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('temporary network error');
      return { result: { addressMatches: [{ matchedAddress: '123 MAIN ST, SPRINGFIELD, IL, 62701', coordinates: { x: -89.65, y: 39.78 } }] } };
    });
    await start({ fetchPlaces });
    const cookie = await signIn();
    const first = await api('places?source=census&q=123+main+st', { cookie });
    expect(first.status).toBe(200);
    expect(first.json.places).toEqual([]);
    const second = await api('places?source=census&q=123+main+st', { cookie });
    expect(second.status).toBe(200);
    expect(second.json.places).toHaveLength(1);
    expect(fetchPlaces).toHaveBeenCalledTimes(2);
  });

  it('store.ensureDir recovers after a transient error', async () => {
    const blocker = join(dir, 'blocked');
    await writeFile(blocker, 'not-a-dir');
    const s = createStore(join(blocker, 'nested'));
    await expect(s.write('a.json', { ok: true })).rejects.toThrow();
    await rm(blocker);
    await expect(s.write('a.json', { ok: true })).resolves.toBeTruthy();
    expect(await s.read('a.json')).toEqual({ ok: true });
  });

  it('refuses sign-in and skips overwriting auth.json if CLI updates auth.json mid-check (TOCTOU)', async () => {
    await writeAuth();
    const daybook = await start();
    expect((await api('session')).json.setup).toBe(true);
    const key = await readFile(join(dir, 'secret.key'));
    const store = (daybook as unknown as { store: { changedAt: (name: string) => Promise<string | 0>; write: (name: string, val: unknown) => Promise<string> } }).store;
    const origChangedAt = store.changedAt;
    let authChecks = 0;
    const cliRevokedAt = clock + 12345;
    store.changedAt = async (name) => {
      if (name === 'auth.json') {
        authChecks += 1;
        // 1st call: knownKeys readAuth; 2nd call: checkCredentials readAuth; 3rd call: pre-write freshness check.
        if (authChecks === 3) {
          const current = JSON.parse(await readFile(join(dir, 'auth.json'), 'utf8'));
          await createStore(dir).write('auth.json', withAuthMac(key, { ...current, revokedBefore: cliRevokedAt }));
        }
      }
      return origChangedAt(name);
    };
    const res = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() } });
    expect(res.status).toBe(401);
    const onDisk = JSON.parse(await readFile(join(dir, 'auth.json'), 'utf8'));
    expect(onDisk.revokedBefore).toBe(cliRevokedAt);
    expect(onDisk.lastTotpStep).toBe(-1);
  });

  it('does not overwrite auth.json with codeLock if CLI modifies auth.json during a failed code check', async () => {
    await writeAuth();
    const daybook = await start();
    expect((await api('session')).json.setup).toBe(true);
    const key = await readFile(join(dir, 'secret.key'));
    const store = (daybook as unknown as { store: { changedAt: (name: string) => Promise<string | 0> } }).store;
    const origChangedAt = store.changedAt;
    let authChecks = 0;
    const cliPasswordHash = await hashPassword('new password from cli', FAST);
    store.changedAt = async (name) => {
      if (name === 'auth.json') {
        authChecks += 1;
        if (authChecks === 3) {
          const current = JSON.parse(await readFile(join(dir, 'auth.json'), 'utf8'));
          await createStore(dir).write('auth.json', withAuthMac(key, { ...current, passwordHash: cliPasswordHash }));
        }
      }
      return origChangedAt(name);
    };
    const res = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: '000000' } });
    expect(res.status).toBe(401);
    const onDisk = JSON.parse(await readFile(join(dir, 'auth.json'), 'utf8'));
    expect(onDisk.passwordHash).toBe(cliPasswordHash);
    expect(onDisk.codeLock).toBeUndefined();
  });

  it('enforces auth.revokedBefore in GET /sessions, saveSessions pruning, and renewal re-check', async () => {
    await writeAuth();
    const daybook = await start();
    const oldCookie = await signIn(true);
    clock += 60_000;
    const key = await readFile(join(dir, 'secret.key'));
    const auth = JSON.parse(await readFile(join(dir, 'auth.json'), 'utf8'));
    await createStore(dir).write('auth.json', withAuthMac(key, { ...auth, revokedBefore: clock }));
    // Sign in after revokedBefore: saveSessions prunes the old revoked session from sessions.json.
    const freshCookie = await signIn(true);
    const listed = await api('sessions', { cookie: freshCookie });
    expect(listed.status).toBe(200);
    expect(listed.json.sessions).toHaveLength(1);
    const onDisk = JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8'));
    expect(onDisk).toHaveLength(1);
    expect((await api('session', { cookie: oldCookie })).json.authenticated).toBe(false);

    // Renewal re-check: if revokedBefore advances between initial authenticate() check and locked renewal, refuse and do not renew.
    clock += 2 * 60 * 60 * 1000;
    const store = (daybook as unknown as { store: { changedAt: (name: string) => Promise<string | 0> } }).store;
    const origChangedAt = store.changedAt;
    let authReads = 0;
    store.changedAt = async (name) => {
      if (name === 'auth.json') {
        authReads += 1;
        // 1st call: route() setup check; 2nd call: authenticate() initial check; 3rd call: locked renewal re-check.
        if (authReads === 3) {
          const latest = JSON.parse(await readFile(join(dir, 'auth.json'), 'utf8'));
          await createStore(dir).write('auth.json', withAuthMac(key, { ...latest, revokedBefore: clock }));
        }
      }
      return origChangedAt(name);
    };
    const renewed = await api('session', { cookie: freshCookie });
    expect(renewed.json.authenticated).toBe(false);
  });

  it('serialises concurrent legacy sessions migration with a concurrent login without losing either session', async () => {
    await writeAuth();
    const legacyToken = 'L'.repeat(43);
    await writeFile(
      join(dir, 'sessions.json'),
      JSON.stringify([
        { id: 'legacy', tokenHash: sha256(legacyToken), created: clock, lastSeen: clock, expires: clock + 86_400_000, trusted: true, agent: 'old', address: '203.0.113.5' },
      ]),
    );
    await start();
    const [checkLegacy, newLogin] = await Promise.all([
      api('session', { cookie: `daybook=${legacyToken}` }),
      api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code(), trusted: true } }),
    ]);
    expect(checkLegacy.json.authenticated).toBe(true);
    expect(newLogin.status).toBe(200);
    const newCookie = (newLogin.headers.get('set-cookie') ?? '').split(';')[0];
    expect((await api('session', { cookie: `daybook=${legacyToken}` })).json.authenticated).toBe(true);
    expect((await api('session', { cookie: newCookie })).json.authenticated).toBe(true);
    const saved = JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8'));
    expect(saved).toHaveLength(2);
  });

  it('cancels upstream response body in fetchJsonCapped when upstream returns non-OK', async () => {
    await writeAuth();
    await start();
    const cookie = await signIn();
    const cancel = vi.fn().mockResolvedValue(undefined);
    const realFetch = globalThis.fetch;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).startsWith('https://photon.komoot.io/')) {
        return { ok: false, status: 503, headers: new Headers(), body: { cancel } } as unknown as Response;
      }
      return realFetch(input, init);
    });
    try {
      const res = await api('places?q=springfield', { cookie });
      expect(res.status).toBe(502);
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});


describe('a damaged sessions.json', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['', '[{"id": "a", "tokenHa'])('counts as an empty list, is put aside and logged, and costs no recovery code its sign-in (%j)', async (damaged) => {
    await writeAuth();
    await writeFile(join(dir, 'sessions.json'), damaged);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await start();
    const res = await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: recoveryCodes[0], trusted: true } });
    expect(res.status).toBe(200);
    expect(res.json.recoveryCodesLeft).toBe(1);
    expect((await api('session', { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] })).json.authenticated).toBe(true);
    const aside = (await readdir(dir)).filter((name) => name.startsWith('sessions.json.damaged-'));
    expect(aside).toHaveLength(1);
    expect(await readFile(join(dir, aside[0]), 'utf8')).toBe(damaged);
    expect(JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8'))).toHaveLength(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain('sessions.json is damaged');
  });

  it('signs nobody in when it breaks while the server runs, and new sign-ins work', async () => {
    await writeAuth();
    await start();
    const cookie = await signIn();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await writeFile(join(dir, 'sessions.json'), 'not json');
    expect((await api('session', { cookie })).json.authenticated).toBe(false);
    expect((await api('session', { cookie: await signIn() })).json.authenticated).toBe(true);
  });

  it('is not how a damaged auth.json is treated: that stays where it is, and nobody gets in', async () => {
    await writeFile(join(dir, 'auth.json'), '{"username": "an');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await start();
    expect((await api('login', { method: 'POST', body: { username: 'anna', password: PASSWORD, code: code() } })).status).toBe(500);
    expect((await api('session')).status).toBe(500);
    expect(await readFile(join(dir, 'auth.json'), 'utf8')).toBe('{"username": "an');
    expect((await readdir(dir)).filter((name) => name.startsWith('auth.json'))).toEqual(['auth.json']);
  });
});

describe('writes to the data folder', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Calls `seen` for each flush to the disk; what it throws is the flush's error. */
  async function onFlush(seen: (folder: boolean) => Promise<void>) {
    const probe = await openFile(join(dir, 'probe'), 'w');
    const prototype = Object.getPrototypeOf(probe) as FileHandle;
    const sync = prototype.sync;
    await probe.close();
    await rm(join(dir, 'probe'));
    return vi.spyOn(prototype, 'sync').mockImplementation(async function (this: FileHandle) {
      await seen((await this.stat()).isDirectory());
      return sync.call(this);
    });
  }

  it('are on the disk before they take the old file\'s place', async () => {
    const store = createStore(dir);
    await store.write('x.json', { v: 1 });
    const atFlush: string[] = [];
    await onFlush(async (folder) => {
      if (folder) return;
      const tmp = (await readdir(dir)).filter((name) => name.endsWith('.tmp'));
      expect(tmp).toHaveLength(1);
      atFlush.push(await readFile(join(dir, 'x.json'), 'utf8'), await readFile(join(dir, tmp[0]), 'utf8'));
    });
    await store.write('x.json', { v: 2 });
    expect(atFlush.map((text) => JSON.parse(text))).toEqual([{ v: 1 }, { v: 2 }]);
    expect(await store.read('x.json')).toEqual({ v: 2 });
  });

  it('fail when the file cannot be flushed, and keep the old one; a folder that cannot be is no error', async () => {
    const store = createStore(dir);
    await store.write('x.json', { v: 1 });
    let broken: 'file' | 'folder' = 'file';
    await onFlush(async (folder) => {
      if (folder === (broken === 'folder')) throw Object.assign(new Error('flush failed'), { code: 'EIO' });
    });
    await expect(store.write('x.json', { v: 2 })).rejects.toThrow('flush failed');
    expect(await store.read('x.json')).toEqual({ v: 1 });
    expect((await readdir(dir)).sort()).toEqual(['index.html', 'x.json']);
    broken = 'folder';
    await store.write('x.json', { v: 3 });
    expect(await store.read('x.json')).toEqual({ v: 3 });
  });
});

describe('settings left blank', () => {
  it('count as not set: the start does not stop, and address search and weather stay on', async () => {
    const asked: string[] = [];
    await writeAuth();
    const blank = { DAYBOOK_DAV_ORIGIN: '', DAYBOOK_CARDDAV_ORIGIN: ' ', DAYBOOK_PLACES_URL: '', DAYBOOK_ADDRESS_URL: ' ', DAYBOOK_WEATHER_URL: '' };
    const daybook = await start({ fetchPlaces: async (url) => (asked.push(new URL(url).hostname), {}) }, blank);
    expect(daybook.davOrigin).toBe('https://caldav.fastmail.com');
    expect(daybook.carddavOrigin).toBe('https://carddav.fastmail.com');
    const cookie = await signIn();
    expect((await api('places?q=coffee', { cookie })).status).toBe(200);
    expect((await api('places?q=123%20main%20st&source=census', { cookie })).status).toBe(200);
    expect((await api('weather?lat=1&lon=2', { cookie })).status).toBe(200);
    expect(asked).toEqual(['photon.komoot.io', 'geocoding.geo.census.gov', 'api.open-meteo.com']);
    for (const value of ['', ' ']) {
      expect((createDaybook({ env: { DAYBOOK_DATA_DIR: value } }) as unknown as { store: { dir: string } }).store.dir).toBe('/data');
    }
  });

  it('are not the same as "off"', async () => {
    await writeAuth();
    await start({}, { DAYBOOK_PLACES_URL: ' OFF ', DAYBOOK_WEATHER_URL: 'off' });
    const cookie = await signIn();
    expect((await api('places?q=coffee', { cookie })).status).toBe(404);
    expect((await api('weather?lat=1&lon=2', { cookie })).status).toBe(404);
  });
});
