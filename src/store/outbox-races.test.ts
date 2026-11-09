// @vitest-environment jsdom
// Daybook: changes made while the server is out of reach, sent later.
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs } from '@/lib/ical/events';

vi.setConfig({ testTimeout: 30_000 });

const USER = 'user1';
const SERVER = { id: USER, kind: 'caldav' as const, name: 'Server', serverUrl: 'https://dav.example.org/', username: 'me', password: 'secret', useProxy: false };

function ics(uid: string, title = uid): string {
  return createEventIcs({
    uid,
    title,
    description: '',
    location: '',
    start: new Date(2026, 10, 12, 9, 0),
    end: new Date(2026, 10, 12, 10, 0),
    allDay: false,
    timezone: 'America/New_York',
    alarms: [],
    busy: true,
    attendees: [],
    categories: [],
  });
}

const title = (data: string | undefined) => (data ? /^SUMMARY:(.*)$/m.exec(data)?.[1].trim() : undefined);

/** The app starting over whatever IndexedDB and localStorage hold; `fake` may carry over a server. */
async function boot(server?: import('@/lib/backend/fake').FakeBackend) {
  vi.resetModules();
  const data = await import('./store/data');
  const outbox = await import('./store/outbox');
  const backends = await import('@/lib/backend');
  const storage = await import('@/lib/storage');
  const { FakeBackend } = await import('@/lib/backend/fake');
  const { BackendError } = await import('@/lib/backend/types');
  const fake = server ?? new FakeBackend();
  backends.registerBackend('caldav', () => fake);
  const { useData } = data;
  await useData.getState().init();
  useData.setState((s) => ({ accounts: [...s.accounts.filter((a) => a.id !== USER), SERVER] }));
  const state = () => useData.getState();
  const cal = (remoteId = 'work') => state().calendars.find((c) => c.remoteId === remoteId)!;
  const titles = (remoteId = 'work') =>
    Object.values(state().objects[cal(remoteId)?.id] ?? {})
      .map((o) => title(o.data))
      .sort();
  const onServer = (remoteId = 'work') =>
    [...fake.calendars.get(remoteId)!.objects.values()].map((o) => title(o.data)).sort();
  const entries = () => outbox.outboxEntries();
  /** The connection drops: every call fails as a network failure would. */
  const offline = () => {
    fake.before = () => {
      throw new BackendError('network', 'No connection');
    };
  };
  const online = () => {
    fake.before = undefined;
  };
  return { ...data, ...outbox, storage, fake, BackendError, state, cal, titles, onServer, entries, offline, online, sync: () => state().syncAccount(USER) };
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function ready() {
  const app = await boot();
  app.fake.addCalendar('work', { components: ['VEVENT', 'VTODO'] });
  return app;
}
const gate = () => { let open!: () => void; const wait = new Promise<void>((r) => (open = r)); return { wait, open }; };

describe('outbox: changes made while sending', () => {
  it('a create deleted while on its way is deleted on the server after it arrives', async () => {
    const app = await ready();
    await app.sync();
    app.offline();
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'Zombie') }]);
    await app.sync().catch(() => {});
    const held = gate();
    app.fake.before = (call) => (call.startsWith('putObject') ? held.wait : undefined);
    const s = app.sync();
    await vi.waitFor(() => expect(app.fake.calls.some((c) => c.startsWith('putObject'))).toBe(true));
    await app.state().applyOps([{ type: 'delete', url, etag: '' }]);
    expect(app.titles()).toEqual([]);
    held.open();
    await s;
    app.fake.before = undefined;
    await app.sync();
    expect(app.titles()).toEqual([]);
  });

  it('a change withdrawn while an earlier one is sent is not sent', async () => {
    const app = await ready();
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'one', data: ics('one', 'One') }]);
    const [url2] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'two', data: ics('two', 'Two') }]);
    await app.sync().catch(() => {});
    const held = gate();
    app.fake.before = (call) => (call.includes('one.ics') ? held.wait : undefined);
    const s = app.sync();
    await vi.waitFor(() => expect(app.fake.calls.some((c) => c.includes('one.ics'))).toBe(true));
    await app.state().applyOps([{ type: 'delete', url: url2, etag: '' }]);
    expect(app.entries().map((e) => title(e.data))).toEqual(['One']);
    held.open();
    await s;
    app.fake.before = undefined;
    await app.sync();
    expect(app.onServer()).toEqual(['One']);
  });

  it('a delete undone while on its way is created again, not a conflict', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Keep'));
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'delete', url, etag: app.state().objects[app.cal().id][url].etag }]);
    await app.sync().catch(() => {});
    const held = gate();
    app.fake.before = (call) => (call.startsWith('deleteObject') ? held.wait : undefined);
    const s = app.sync();
    await vi.waitFor(() => expect(app.fake.calls.some((c) => c.startsWith('deleteObject'))).toBe(true));
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'Keep') }]);
    held.open();
    await s;
    app.fake.before = undefined;
    await app.sync();
    expect(app.entries()).toEqual([]);
  });
});
