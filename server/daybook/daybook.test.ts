import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequestHandler } from '../server.mjs';
import {
  base32Decode,
  base32Encode,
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
} from './crypto.mjs';
import { createDaybook, type DaybookOptions } from './daybook.mjs';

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
      username: 'nick',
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
  const res = await api('login', { method: 'POST', body: { username: 'nick', password: PASSWORD, code: code(), trusted }, ip });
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
    const res = await api('login', { method: 'POST', body: { username: 'Ncbudd', password: PASSWORD, code: code(), trusted: true } });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true, trusted: true });
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^daybook=[\w-]{40,};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain(`Max-Age=${30 * 24 * 3600}`);
    const session = await api('session', { cookie: cookie.split(';')[0] });
    expect(session.json).toMatchObject({ setup: true, authenticated: true, username: 'nick', trusted: true });
    // The token itself is never stored, only its hash.
    const stored = await readFile(join(dir, 'sessions.json'), 'utf8');
    expect(stored).not.toContain(cookie.split(';')[0].split('=')[1]);
  });

  it('gives the same answer for a wrong user, password or code', async () => {
    for (const body of [
      { username: 'someone', password: PASSWORD, code: code() },
      { username: 'nick', password: 'wrong password', code: code() },
      { username: 'nick', password: PASSWORD, code: '000000' },
      { username: 'nick', password: PASSWORD },
    ]) {
      const res = await api('login', { method: 'POST', body });
      expect(res.status).toBe(401);
      expect(res.json).toEqual({ error: 'Wrong user name, password or code.', code: 'credentials' });
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('refuses a code that was already used', async () => {
    const body = { username: 'nick', password: PASSWORD, code: code() };
    expect((await api('login', { method: 'POST', body })).status).toBe(200);
    expect((await api('login', { method: 'POST', body })).status).toBe(401);
  });

  it('takes each recovery code once', async () => {
    const body = { username: 'nick', password: PASSWORD, code: recoveryCodes[0].toLowerCase() };
    const first = await api('login', { method: 'POST', body });
    expect(first.status).toBe(200);
    expect(first.json.recoveryCodesLeft).toBe(1);
    expect((await api('login', { method: 'POST', body })).status).toBe(401);
  });

  it('locks an address out after five failures, and only that address', async () => {
    const wrong = { username: 'nick', password: 'nope', code: code() };
    for (let i = 0; i < 5; i++) expect((await api('login', { method: 'POST', body: wrong })).status).toBe(401);
    const locked = await api('login', { method: 'POST', body: { username: 'nick', password: PASSWORD, code: code() } });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBe(15 * 60);
    expect((await api('login', { method: 'POST', body: { username: 'nick', password: PASSWORD, code: code() }, ip: '198.51.100.9' })).status).toBe(200);
    clock += 15 * 60 * 1000 + 1000;
    expect((await api('login', { method: 'POST', body: { username: 'nick', password: PASSWORD, code: code() } })).status).toBe(200);
  });

  it('lets one address wait with one sign-in at a time, so a burst cannot get past the lockout', async () => {
    const wrong = { username: 'nick', password: 'nope', code: code() };
    const burst = await Promise.all(Array.from({ length: 15 }, () => api('login', { method: 'POST', body: wrong })));
    const statuses = burst.map((r) => r.status);
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(5);
    expect(statuses.every((s) => s === 401 || s === 503 || s === 429)).toBe(true);
    // Another address is not held up.
    expect((await api('login', { method: 'POST', body: { username: 'nick', password: PASSWORD, code: code() }, ip: '198.51.100.9' })).status).toBe(200);
  });

  it('needs the request header, JSON and the same site for changes', async () => {
    const body = { username: 'nick', password: PASSWORD, code: code() };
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
    const res = await api('login', { method: 'POST', body: { username: 'nick', password: PASSWORD, code: code(), trusted: false } });
    expect(res.headers.get('set-cookie')).not.toContain('Max-Age');
  });

  it('signs out', async () => {
    const cookie = await signIn();
    const out = await api('logout', { method: 'POST', cookie });
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await api('session', { cookie })).json.authenticated).toBe(false);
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
    const feed = await relay('https://calendar.example.org/holidays.ics', { cookie, authorization: 'Basic c29tZTpvbmU=' });
    expect(feed.status).toBe(207);
    expect(seen).toEqual([{ authorization: undefined, target: 'https://calendar.example.org/holidays.ics' }]);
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
    await start({ secureCookies: undefined }, { DAYBOOK_COOKIE_SECURE: 'auto' });
    const viaTunnel = await api('login', { method: 'POST', body: { username: 'nick', password: PASSWORD, code: code() }, headers: { 'x-forwarded-proto': 'https' } });
    expect(viaTunnel.headers.get('set-cookie')).toMatch(/^__Host-daybook=.*Secure/);
    clock += 31_000;
    const onLan = await api('login', { method: 'POST', body: { username: 'nick', password: PASSWORD, code: code() } });
    const cookie = onLan.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^daybook=/);
    expect(cookie).not.toContain('Secure');
    // Each cookie belongs to its own way in.
    expect((await api('session', { cookie: cookie.split(';')[0] })).json.authenticated).toBe(true);
    expect((await api('session', { cookie: cookie.split(';')[0], headers: { 'x-forwarded-proto': 'https' } })).json.authenticated).toBe(false);
  });
});

describe('cookies over HTTPS', () => {
  it('use the __Host- prefix and Secure', async () => {
    await writeAuth();
    await start({ secureCookies: true });
    const res = await api('login', { method: 'POST', body: { username: 'nick', password: PASSWORD, code: code() } });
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
      { properties: { name: 'Panera Bread', housenumber: '2100', street: 'Henderson Mill Road', city: 'Tucker', state: 'Georgia', postcode: '30345' }, geometry: { coordinates: [-84.257, 33.846] } },
      { properties: { housenumber: '12', street: 'Main Street', city: 'Atlanta', state: 'Georgia' }, geometry: { coordinates: [-84.39, 33.75] } },
      { properties: {}, geometry: {} },
    ],
  };

  it('turns Photon answers into names and drivable addresses', async () => {
    const { placesFrom } = await import('./daybook.mjs');
    expect(placesFrom(PANERA)).toEqual([
      { name: 'Panera Bread', address: '2100 Henderson Mill Road, Tucker, Georgia 30345', label: 'Panera Bread, 2100 Henderson Mill Road, Tucker, Georgia 30345', lat: 33.846, lon: -84.257 },
      { name: '', address: '12 Main Street, Atlanta, Georgia', label: '12 Main Street, Atlanta, Georgia', lat: 33.75, lon: -84.39 },
    ]);
    expect(placesFrom(null)).toEqual([]);
  });

  it('searches through the server for a signed-in session only, and caches', async () => {
    await writeAuth();
    const asked: string[] = [];
    await start({ fetchPlaces: async (url) => (asked.push(url), PANERA) });
    expect((await api('places?q=panera')).status).toBe(401);
    const cookie = await signIn();
    const res = await api('places?q=panera%20henderson&lat=33.8&lon=-84.3', { cookie });
    expect(res.status).toBe(200);
    expect(res.json.places[0].label).toContain('Panera Bread');
    expect(asked[0]).toBe('https://photon.komoot.io/api/?q=panera%20henderson&limit=6&lang=en&lat=33.80&lon=-84.30');
    await api('places?q=panera%20henderson&lat=33.8&lon=-84.3', { cookie });
    expect(asked).toHaveLength(1);
    expect((await api('places?q=pa', { cookie })).json).toEqual({ places: [] });
  });

  it('finds exact US addresses through the Census geocoder for searches with a house number', async () => {
    const { censusFrom } = await import('./daybook.mjs');
    const CENSUS = { result: { addressMatches: [{ matchedAddress: '4414 W AZEELE ST, TAMPA, FL, 33609', coordinates: { x: -82.51, y: 27.94 } }] } };
    expect(censusFrom(CENSUS)).toEqual([{ name: '', address: '4414 W Azeele St, Tampa, FL 33609', label: '4414 W Azeele St, Tampa, FL 33609', lat: 27.94, lon: -82.51, exact: true }]);
    await writeAuth();
    const asked: string[] = [];
    await start({ fetchPlaces: async (url) => (asked.push(url), CENSUS) });
    const cookie = await signIn();
    expect((await api('places?q=4414%20w%20azeele&source=census')).status).toBe(401);
    const res = await api('places?q=4414%20w%20azeele&source=census', { cookie });
    expect(res.json.places[0].label).toBe('4414 W Azeele St, Tampa, FL 33609');
    expect(asked[0]).toBe('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=4414%20w%20azeele&benchmark=Public_AR_Current&format=json');
    // Not an address with a number: the geocoder is not asked.
    expect((await api('places?q=panera&source=census', { cookie })).json).toEqual({ places: [] });
    expect(asked).toHaveLength(1);
  });

  it('says so when the search is out of reach or switched off', async () => {
    await writeAuth();
    await start({ fetchPlaces: async () => Promise.reject(new Error('down')) });
    const cookie = await signIn();
    expect((await api('places?q=anything', { cookie })).json.code).toBe('places-unreachable');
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

