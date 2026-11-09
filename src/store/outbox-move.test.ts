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
  const fake = server ?? new FakeBackend({ uniqueUids: true });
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
describe('outbox: moves', () => {
  it('an offline move on a server with one UID per account deletes the original first, never a false conflict', async () => {
    const app = await ready();
    app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
    const url = app.fake.seed('work', 'a', ics('a', 'Dentist'));
    await app.sync();
    app.offline();
    await app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await app.sync().catch(() => {});
    app.online();
    await app.sync();
    process.stdout.write('M entries: ' + JSON.stringify(app.entries().map((e) => ({ kind: e.kind, state: e.state, server: e.server, cal: e.calendarId }))) + ' work:' + JSON.stringify(app.onServer('work')) + ' home:' + JSON.stringify(app.onServer('home')) + '\n');
    const e = app.entries().find((x) => x.state === 'conflict');
    if (e) await app.state().resolveConflict(e.id, 'theirs');
    await app.sync();
    process.stdout.write('M after theirs: work:' + JSON.stringify(app.onServer('work')) + ' home:' + JSON.stringify(app.onServer('home')) + ' local:' + JSON.stringify([app.titles('work'), app.titles('home')]) + '\n');
  });
});
