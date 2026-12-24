// @vitest-environment jsdom
import { IDBFactory } from 'fake-indexeddb';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBackend } from '@/lib/backend';
import { FakeBackend } from '@/lib/backend/fake';
import { proxyTransport } from '@/lib/dav/transport';
import { useApp } from '@/store/app';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { SIGNED_OUT_EVENT } from './api';
import { ensureManagedAccount } from './account';
import { startSessionConfirm } from './DaybookRuntime';
import { describeAgent, signOutHere } from './DaybookSettings';
import { runDaybookGate } from './Gate';
import { setDaybookMode } from './mode';

const queue = vi.hoisted(() => ({ entries: [] as unknown[] }));
vi.mock('@/lib/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/storage')>()),
  loadQueue: vi.fn(async () => queue.entries),
}));

vi.mock('@/lib/backend/caldav', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/backend/caldav')>()),
  discoverCalDav: vi.fn(async () => ({ principalUrl: 'https://caldav.fastmail.com/dav/principals/user/me/', homeUrl: 'https://caldav.fastmail.com/dav/calendars/user/me/', displayName: 'Fastmail' })),
}));

type Route = (init: RequestInit | undefined) => Response | Promise<Response>;
let routes: Record<string, Route>;
let requests: { url: string; init?: RequestInit }[];
let reload: ReturnType<typeof vi.fn>;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }),
  });
  reload = vi.fn();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
  routes = {};
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      const path = url.replace(/^https?:\/\/[^/]+/, '');
      const route = routes[path];
      if (!route) return new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } });
      return route(init);
    }),
  );
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setDaybookMode({ enabled: false, offline: false });
});

const container = () => document.body.appendChild(document.createElement('div'));

function type(label: string, value: string) {
  const input = [...document.querySelectorAll('label')].find((l) => l.textContent?.trim() === label)!.control as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const text = () => document.body.textContent ?? '';

describe('the sign-in gate', () => {
  it('leaves a server without Daybook alone', async () => {
    await expect(runDaybookGate(container())).resolves.toEqual({ enabled: false, offline: false });
  });

  it('lets a signed-in browser straight through and remembers the sign-in, never the token', async () => {
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: true, username: 'anna', trusted: true, expires: Date.now() + 1e9, sessionId: 's1' });
    await expect(runDaybookGate(container())).resolves.toEqual({ enabled: true, offline: false });
    expect(JSON.parse(localStorage.getItem('daybook.session')!)).toMatchObject({ username: 'anna', trusted: true, sessionId: 's1' });
    expect(requests[0].init?.credentials).toBe('same-origin');
  });

  it('signs in with password and code', async () => {
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: false });
    routes['/api/daybook/login'] = (init) => {
      expect((init?.headers as Record<string, string>)['x-daybook-request']).toBe('1');
      expect(JSON.parse(String(init?.body))).toEqual({ username: 'anna', password: 'pw', code: '123456', trusted: true });
      return json(200, { ok: true, trusted: true, expires: Date.now() + 1e9, sessionId: 's2' });
    };
    const gate = runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain('Sign in to your calendar'));
    await act(async () => {
      type('User name', 'anna');
      type('Password', 'pw');
      type('Code from your authenticator app', '123456');
    });
    await act(async () => document.querySelector('form')!.requestSubmit());
    await expect(gate).resolves.toEqual({ enabled: true, offline: false });
    expect(reload).not.toHaveBeenCalled();
  });

  it('asks for the missing fields without going to the server', async () => {
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: false });
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain('Sign in to your calendar'));
    await act(async () => document.querySelector('form')!.requestSubmit());
    expect(text()).toContain('Enter your user name, password and code.');
    expect(requests.some((r) => r.url.includes('/api/daybook/login'))).toBe(false);
  });

  it('says how long a lockout lasts', async () => {
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: false });
    routes['/api/daybook/login'] = () => json(429, { error: 'Too many', code: 'locked' }, { 'retry-after': '900' });
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain('Sign in to your calendar'));
    await act(async () => {
      type('User name', 'anna');
      type('Password', 'pw');
      type('Code from your authenticator app', '123456');
    });
    await act(async () => document.querySelector('form')!.requestSubmit());
    await vi.waitFor(() => expect(text()).toContain('Try again in 15 minutes'));
  });

  it('switches to keeping nothing on disk for "not my device"', async () => {
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: false });
    routes['/api/daybook/login'] = () => json(200, { ok: true, trusted: false, expires: Date.now() + 7.2e6, sessionId: 's3' });
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain('Not my device'));
    await act(async () => (document.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
    expect(text()).toContain('Nothing is saved in this browser');
    await act(async () => {
      type('User name', 'anna');
      type('Password', 'pw');
      type('Code from your authenticator app', '123456');
    });
    await act(async () => document.querySelector('form')!.requestSubmit());
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sessionStorage.getItem('daybook.ephemeral')).toBe('1');
    expect(localStorage.getItem('daybook.session')).toBeNull();
  });

  it('starts offline on a trusted device when the server is out of reach', async () => {
    localStorage.setItem('daybook.session', JSON.stringify({ username: 'anna', trusted: true, expires: Date.now() + 1e9, sessionId: 's1' }));
    routes['/api/daybook/session'] = () => Promise.reject(new TypeError('Failed to fetch'));
    await expect(runDaybookGate(container())).resolves.toEqual({ enabled: true, offline: true });
  });

  it('says the server is out of reach anywhere else', async () => {
    routes['/api/daybook/session'] = () => Promise.reject(new TypeError('Failed to fetch'));
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain("Can't reach the server"));
  });

  it('lets "Try again" be pressed again after a second failure', async () => {
    let calls = 0;
    routes['/api/daybook/session'] = () => {
      calls++;
      return Promise.reject(new TypeError('Failed to fetch'));
    };
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain("Can't reach the server"));
    const retry = () => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Try again')) as HTMLButtonElement;
    await act(async () => retry().click());
    await vi.waitFor(() => expect(calls).toBe(2));
    await vi.waitFor(() => expect(retry().disabled).toBe(false));
    await act(async () => retry().click());
    await vi.waitFor(() => expect(calls).toBe(3));
  });

  it('asks for setup on a fresh server', async () => {
    routes['/api/daybook/session'] = () => json(200, { setup: false, authenticated: false });
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain('node server/daybook/cli.mjs setup'));
  });

  it('wipes what it kept when the session was ended elsewhere', async () => {
    localStorage.setItem('daybook.session', JSON.stringify({ username: 'anna', trusted: true, expires: Date.now() + 1e9, sessionId: 's1' }));
    localStorage.setItem('calendar.data', '{"accounts":[]}');
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: false });
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain('You were signed out'));
    expect(localStorage.getItem('calendar.data')).toBeNull();
  });
});

describe('signing out while the server is out of reach', () => {
  const signedIn = () => json(200, { setup: true, authenticated: true, username: 'anna', trusted: true, expires: Date.now() + 1e9, sessionId: 's1' });

  it('signs out there at the next start, before the old cookie can open anything', async () => {
    localStorage.setItem('calendar.settings', 'x');
    routes['/api/daybook/logout'] = () => Promise.reject(new TypeError('offline'));
    await signOutHere();
    expect(localStorage.getItem('calendar.settings')).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);

    let session = true;
    requests = [];
    routes['/api/daybook/logout'] = () => {
      session = false;
      return new Response(null, { status: 204 });
    };
    routes['/api/daybook/session'] = () => (session ? signedIn() : json(200, { setup: true, authenticated: false }));
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain('Sign in to your calendar'));
    expect(requests.map((r) => r.url.split('/').pop())).toEqual(['logout', 'session']);
    expect(localStorage.length).toBe(0);
  });

  it('stays shut while the server cannot be told', async () => {
    routes['/api/daybook/logout'] = () => json(500, { error: 'x', code: 'server' });
    routes['/api/daybook/session'] = signedIn;
    await signOutHere();
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain("Can't reach the server"));
    expect(localStorage.getItem('daybook.session')).toBeNull();
  });

  it('asks nothing more of a server that has signed it out', async () => {
    routes['/api/daybook/logout'] = () => new Response(null, { status: 204 });
    routes['/api/daybook/session'] = signedIn;
    await signOutHere();
    requests = [];
    await runDaybookGate(container());
    expect(requests.map((r) => r.url.split('/').pop())).toEqual(['session']);
  });
});

describe('the server-managed Fastmail account', () => {
  let server: FakeBackend;
  beforeEach(() => {
    server = new FakeBackend();
    server.addCalendar('personal', { displayName: 'Personal', components: ['VEVENT'], order: 0 });
    server.addCalendar('tasks', { displayName: 'tasks', components: ['VTODO'], order: 1 });
    registerBackend('caldav', () => server);
    useApp.setState({ onboarded: false, storageMode: null });
    useData.setState({ accounts: [{ id: 'local', kind: 'local', name: 'On this device', useProxy: false }], calendars: [] });
    useSettings.setState({ defaultCalendarId: undefined, defaultTaskListId: undefined });
  });

  it('is added on the first run, with no password in the browser', async () => {
    setDaybookMode({ enabled: true, offline: false });
    routes['/api/daybook/fastmail'] = () => json(200, { origin: 'https://caldav.fastmail.com', source: 'environment', username: 'me@example.com', setAt: null });
    await expect(ensureManagedAccount()).resolves.toBe('added');
    const account = useData.getState().accounts.find((a) => a.managed)!;
    expect(account).toMatchObject({ kind: 'caldav', managed: true, password: '', useProxy: true, serverUrl: 'https://caldav.fastmail.com/dav/', username: 'me@example.com' });
    expect(account.passwordBox).toBeUndefined();
    expect(useApp.getState()).toMatchObject({ onboarded: true, storageMode: 'caldav' });
    expect(useSettings.getState()).toMatchObject({ defaultCalendarId: `${account.id}|personal`, defaultTaskListId: `${account.id}|tasks` });
    await expect(ensureManagedAccount()).resolves.toBe('exists');
  });

  it('still ends the first run when the server has no Fastmail login', async () => {
    setDaybookMode({ enabled: true, offline: false });
    routes['/api/daybook/fastmail'] = () => json(200, { origin: 'https://caldav.fastmail.com', source: 'none', username: null, setAt: null });
    await expect(ensureManagedAccount()).resolves.toBe('no-fastmail');
    expect(useApp.getState().onboarded).toBe(true);
  });
});

describe('the proxy transport', () => {
  it('sends the session cookie and reports a session that ended', async () => {
    routes['/dav-proxy'] = () => json(401, { error: 'Sign in to Daybook first.', code: 'daybook-signin' }, { 'x-dav-proxy-error': '1' });
    const ended = vi.fn();
    window.addEventListener(SIGNED_OUT_EVENT, ended);
    await expect(proxyTransport('/dav-proxy')({ method: 'PROPFIND', url: 'https://caldav.fastmail.com/dav/' })).rejects.toThrow('Sign in to Daybook first.');
    expect(requests[0].init?.credentials).toBe('same-origin');
    expect(ended).toHaveBeenCalledOnce();
    window.removeEventListener(SIGNED_OUT_EVENT, ended);
  });
});

describe('describeAgent', () => {
  it.each([
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:144.0) Gecko/20100101 Firefox/144.0', 'Firefox on Windows'],
    ['Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36', 'Chrome on Android'],
    ['Mozilla/5.0 (X11; Fedora; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0', 'Firefox on Linux'],
    ['curl/8.0', 'A browser'],
  ])('%s', (agent, expected) => expect(describeAgent(agent)).toBe(expected));
});

describe('the randomUUID fallback for plain-http pages', () => {
  it('makes version 4 ids', async () => {
    const { randomUuidFallback } = await import('./polyfills');
    const ids = new Set(Array.from({ length: 200 }, () => randomUuidFallback()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('unsent changes at sign-in', () => {
  it('are kept, not wiped, when the session ended', async () => {
    queue.entries = [{ id: 'e1' }, { id: 'e2' }];
    localStorage.setItem('daybook.session', JSON.stringify({ username: 'anna', trusted: true, expires: Date.now() + 1e9, sessionId: 's1' }));
    localStorage.setItem('calendar.data', '{"accounts":[]}');
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: false });
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain('2 changes you made are kept on this device'));
    expect(localStorage.getItem('calendar.data')).not.toBeNull();
    queue.entries = [];
  });

  it('keep the device from starting offline once the server has refused its session (audit SEC-6)', async () => {
    queue.entries = [{ id: 'e1' }];
    localStorage.setItem('daybook.session', JSON.stringify({ username: 'anna', trusted: true, expires: Date.now() + 1e9, sessionId: 's1', verifiedAt: Date.now() }));
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: false });
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain('1 change you made is kept on this device'));
    expect(JSON.parse(localStorage.getItem('daybook.session')!)).toMatchObject({ revoked: true });
    // Opened again with the network blocked: no calendar without signing in.
    document.body.innerHTML = '';
    routes['/api/daybook/session'] = () => Promise.reject(new TypeError('Failed to fetch'));
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain("Can't reach the server"));
    queue.entries = [];
  });

  it('are not wiped when the list of them cannot be read', async () => {
    queue.entries = null as unknown as unknown[];
    localStorage.setItem('daybook.session', JSON.stringify({ username: 'anna', trusted: true, expires: Date.now() + 1e9, sessionId: 's1' }));
    localStorage.setItem('calendar.data', '{"accounts":[]}');
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: false });
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain('Your session ended. Sign in again.'));
    expect(localStorage.getItem('calendar.data')).not.toBeNull();
    queue.entries = [];
  });
});

describe('a browser whose storage is full', () => {
  const full = () =>
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
  const before = JSON.stringify({ username: 'anna', trusted: true, expires: Date.now() + 20 * 86400000, sessionId: 's1', verifiedAt: Date.now() - 86400000 });

  it('still opens the calendar', async () => {
    localStorage.setItem('daybook.session', before);
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: true, username: 'anna', trusted: true, expires: Date.now() + 1e9, sessionId: 's1' });
    const spy = full();
    try {
      expect(await runDaybookGate(container())).toEqual({ enabled: true, offline: false });
    } finally {
      spy.mockRestore();
    }
    expect(localStorage.getItem('daybook.session')).toBe(before);
  });

  it('shows the sign-in when the session ended, and does not start offline after that', async () => {
    queue.entries = [{ id: 'e1' }];
    localStorage.setItem('daybook.session', before);
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: false });
    const spy = full();
    try {
      void runDaybookGate(container());
      await vi.waitFor(() => expect(text()).toContain('1 change you made is kept on this device'));
    } finally {
      spy.mockRestore();
      queue.entries = [];
    }
    expect(localStorage.getItem('daybook.session')).toBeNull();
  });
});

describe('starting offline (audit SEC-6)', () => {
  const marker = (extra: object) => localStorage.setItem('daybook.session', JSON.stringify({ username: 'anna', trusted: true, expires: Date.now() + 20 * 86400000, sessionId: 's1', ...extra }));

  it('remembers when the server last confirmed the session', async () => {
    routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: true, username: 'anna', trusted: true, expires: Date.now() + 1e9, sessionId: 's1' });
    await runDaybookGate(container());
    expect(JSON.parse(localStorage.getItem('daybook.session')!).verifiedAt).toBeGreaterThan(Date.now() - 60_000);
  });

  it('is allowed for a week after the server last confirmed the session', async () => {
    marker({ verifiedAt: Date.now() - 6 * 86400000 });
    routes['/api/daybook/session'] = () => Promise.reject(new TypeError('Failed to fetch'));
    await expect(runDaybookGate(container())).resolves.toEqual({ enabled: true, offline: true });
  });

  it('is refused after that, though the session has not expired, and nothing is wiped', async () => {
    marker({ verifiedAt: Date.now() - 8 * 86400000 });
    localStorage.setItem('calendar.data', '{"accounts":[]}');
    routes['/api/daybook/session'] = () => Promise.reject(new TypeError('Failed to fetch'));
    void runDaybookGate(container());
    await vi.waitFor(() => expect(text()).toContain("Can't reach the server"));
    expect(localStorage.getItem('calendar.data')).not.toBeNull();
  });
});

describe('a page that stays open for weeks', () => {
  const DAY = 86400000;
  const stored = () => JSON.parse(localStorage.getItem('daybook.session') ?? 'null');

  it('has its session confirmed by the server, so the cookie is renewed and the device may still start offline', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 10, 1) });
    let stop = () => {};
    try {
      routes['/api/daybook/session'] = () => json(200, { setup: true, authenticated: true, username: 'anna', trusted: true, expires: Date.now() + 30 * DAY, sessionId: 's1' });
      await runDaybookGate(container());
      stop = startSessionConfirm();
      requests = [];
      await vi.advanceTimersByTimeAsync(9 * DAY);
      expect(requests.length).toBeGreaterThanOrEqual(9);
      expect(requests.length).toBeLessThanOrEqual(18);
      expect(stored().expires).toBeGreaterThan(Date.now() + 29 * DAY);
      // The computer starts again without a network.
      routes['/api/daybook/session'] = () => Promise.reject(new TypeError('Failed to fetch'));
      await expect(runDaybookGate(container())).resolves.toEqual({ enabled: true, offline: true });
      // An answer that comes after signing out brings nothing back.
      routes['/api/daybook/session'] = async () => {
        localStorage.clear();
        return json(200, { setup: true, authenticated: true, username: 'anna', trusted: true, expires: Date.now() + 30 * DAY, sessionId: 's1' });
      };
      await vi.advanceTimersByTimeAsync(DAY);
      expect(stored()).toBeNull();
    } finally {
      stop();
      vi.useRealTimers();
    }
  });
});

describe('the outbox notice and dialog', () => {
  const ICS = (title: string) => `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nSUMMARY:${title}\r\nDTSTART:20261112T150000\r\nLOCATION:456 Oak Ave\\, Riverdale\\, NY 10471\r\nEND:VEVENT\r\nEND:VCALENDAR`;

  it('describes an item from its text', async () => {
    const { describeItem } = await import('./OutboxUi');
    const item = describeItem(ICS('Dentist'));
    expect(item.title).toBe('Dentist');
    expect(item.where).toBe('456 Oak Ave, Riverdale, NY 10471');
    expect(item.when).toMatch(/2026/);
    expect(describeItem(undefined).title).toBe('(deleted)');
  });

  it('shows a UTC time in the zone of the device, not as written', async () => {
    const { describeItem } = await import('./OutboxUi');
    const utc = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:y', 'SUMMARY:Call', 'DTSTART:20261106T200000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const local = new Date(Date.UTC(2026, 10, 6, 20, 0)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    expect(describeItem(utc).when).toBe(local);
  });

  it('asks for a choice and offers keep mine, the other, or both', async () => {
    const { createElement: h } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { useOutbox } = await import('@/store/outbox');
    const { OutboxNotice } = await import('./OutboxUi');
    const resolve = vi.fn(async () => {});
    useData.setState({ resolveConflict: resolve } as never);
    useOutbox.setState({
      entries: [{ id: 'c1', accountId: 'a', calendarId: 'a|work', url: 'u1', kind: 'update', data: ICS('Dentist at 3'), etag: '"1"', at: Date.now(), state: 'conflict', server: { etag: '"2"', data: ICS('Dentist new address') } }],
    });
    const root = createRoot(container());
    await act(async () => root.render(h(OutboxNotice)));
    expect(text()).toContain('1 change needs your choice');
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Review')!.click());
    expect(text()).toContain('Dentist at 3');
    expect(text()).toContain('Dentist new address');
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Keep both')!.click());
    expect(resolve).toHaveBeenCalledWith('c1', 'both');
    await act(async () => root.unmount());
    useOutbox.setState({ entries: [] });
  });

  it('stays quiet about a change that is just being sent', async () => {
    const { createElement: h } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { useOutbox } = await import('@/store/outbox');
    const { OutboxNotice } = await import('./OutboxUi');
    useOutbox.setState({ entries: [{ id: 'p1', accountId: 'a', calendarId: 'a|work', url: 'u2', kind: 'create', data: ICS('New'), etag: '', at: Date.now(), state: 'pending' }] });
    const root = createRoot(container());
    await act(async () => root.render(h(OutboxNotice)));
    expect(document.querySelector('[data-outbox-notice]')).toBeNull();
    useOutbox.setState({ entries: [{ id: 'p1', accountId: 'a', calendarId: 'a|work', url: 'u2', kind: 'create', data: ICS('New'), etag: '', at: Date.now() - 20_000, state: 'pending' }] });
    await vi.waitFor(() => expect(text()).toContain('1 change saved on this device. It’ll sync'));
    await act(async () => root.unmount());
    useOutbox.setState({ entries: [] });
  });
});

describe('describeItem with a time zone in the file', () => {
  it('reads the event, not the VTIMEZONE before it (found by hand: "Mar 8, 1970")', async () => {
    const { describeItem } = await import('./OutboxUi');
    const data = [
      'BEGIN:VCALENDAR',
      'BEGIN:VTIMEZONE',
      'TZID:America/New_York',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700308T020000',
      'END:DAYLIGHT',
      'END:VTIMEZONE',
      'BEGIN:VEVENT',
      'UID:x',
      'SUMMARY:Dentist',
      'DTSTART;TZID=America/New_York:20261112T150000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    expect(describeItem(data).when).toMatch(/2026/);
    expect(describeItem(data).when).not.toMatch(/1970/);
  });
});
