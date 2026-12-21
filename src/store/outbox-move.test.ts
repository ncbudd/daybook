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
  const data = await import('./data');
  const outbox = await import('./outbox');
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
    expect(app.entries()).toEqual([]);
    expect(app.onServer('work')).toEqual([]);
    expect(app.onServer('home')).toEqual(['Dentist']);
    expect(app.titles('home')).toEqual(['Dentist']);
  });
});

/** A move made offline from "work" to "home"; `fail` then answers the copy when it is sent. */
async function movedOffline(options: { uniqueUids: boolean }) {
  const app = await boot();
  Object.assign((app.fake as unknown as { options: object }).options, options);
  app.fake.addCalendar('work', { components: ['VEVENT', 'VTODO'] });
  app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
  const url = app.fake.seed('work', 'a', ics('a', 'Dentist'));
  await app.sync();
  app.offline();
  await app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
  await app.sync().catch(() => {});
  app.online();
  /** The server answers every create in `remoteId` with `status`. */
  const refuseIn = (remoteId: string, status: number) => {
    app.fake.before = (call) => {
      if (call.startsWith(`putObject create fake://${remoteId}/`)) throw new app.BackendError(status === 403 ? 'forbidden' : 'other', `Answered ${status}`, { status });
    };
  };
  return { ...app, refuseIn };
}

describe('outbox: a move whose copy the server does not take (audit 2026-12-21)', () => {
  it.each([403, 500])('refused with %i: the original stays on the server until the copy has arrived', async (status) => {
    const app = await movedOffline({ uniqueUids: false });
    app.refuseIn('home', status);
    await app.sync();
    await app.sync();
    expect(app.onServer('work')).toEqual(['Dentist']);
    expect(app.entries().map((e) => [e.kind, e.state])).toEqual([['create', 'failed'], ['delete', 'pending']]);

    app.online();
    await app.state().retryChange(app.entries()[0].id);
    expect(app.entries()).toEqual([]);
    expect(app.onServer('work')).toEqual([]);
    expect(app.onServer('home')).toEqual(['Dentist']);
  });

  it('busy (503): both changes wait and the next sync sends them', async () => {
    const app = await movedOffline({ uniqueUids: false });
    app.refuseIn('home', 503);
    await app.sync();
    expect(app.onServer('work')).toEqual(['Dentist']);
    expect(app.entries().map((e) => e.state)).toEqual(['pending', 'pending']);
    app.online();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.onServer('work')).toEqual([]);
    expect(app.onServer('home')).toEqual(['Dentist']);
  });

  it('discarded: the original is where it was', async () => {
    const app = await movedOffline({ uniqueUids: false });
    app.refuseIn('home', 403);
    await app.sync();
    app.online();
    await app.state().discardChange(app.entries()[0].id);
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.onServer('work')).toEqual(['Dentist']);
    expect(app.titles('work')).toEqual(['Dentist']);
    expect(app.titles('home')).toEqual([]);
  });

  it('one UID per account, refused after the original made room: discarding puts the original back', async () => {
    const app = await movedOffline({ uniqueUids: true });
    // The first try runs into the UID, which lets the delete through; the second is refused.
    let creates = 0;
    app.fake.before = (call) => {
      if (call.startsWith('putObject create fake://home/') && ++creates > 1) throw new app.BackendError('forbidden', 'No', { status: 403 });
    };
    await app.sync();
    expect(app.onServer('work')).toEqual([]);
    expect(app.entries()).toMatchObject([{ kind: 'create', state: 'failed', original: { calendarId: app.cal('work').id } }]);

    // Also after a restart in between.
    const again = await boot(app.fake);
    app.fake.before = undefined;
    await again.state().discardChange(again.entries()[0].id);
    await again.sync();
    expect(again.entries()).toEqual([]);
    expect(again.onServer('work')).toEqual(['Dentist']);
    expect(again.onServer('home')).toEqual([]);
  });

  it('the target calendar deleted before the copy was sent: the original stays', async () => {
    const app = await movedOffline({ uniqueUids: false });
    app.refuseIn('home', 403);
    await app.sync();
    await app.state().deleteCalendar(app.cal('home').id);
    app.online();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.onServer('work')).toEqual(['Dentist']);
  });
});

describe('outbox: a series split offline (audit 2026-12-21)', () => {
  /** "This and following" of a daily series, made offline: the series ends, another goes on. */
  async function splitOffline() {
    const app = await ready();
    app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
    const series = ics('s', 'Series').replace('SUMMARY:', 'RRULE:FREQ=DAILY;COUNT=10\r\nSUMMARY:');
    const url = app.fake.seed('work', 's', series);
    await app.sync();
    app.offline();
    const etag = app.state().objects[app.cal().id][url].etag;
    const ended = series.replace('COUNT=10', 'COUNT=4').replace('SUMMARY:Series', 'SUMMARY:Ended');
    const [, rest] = await app.state().applyOps([
      { type: 'update', url, etag, data: ended },
      { type: 'create', calendarId: app.cal().id, uid: 'r', data: ics('r', 'Rest') },
    ]);
    await app.sync().catch(() => {});
    app.online();
    return { ...app, url, rest };
  }

  it('does not end the series on the server while the part that goes on is refused', async () => {
    const app = await splitOffline();
    app.fake.before = (call) => {
      if (call.startsWith('putObject create')) throw new app.BackendError('forbidden', 'No', { status: 403 });
    };
    await app.sync();
    expect(app.onServer()).toEqual(['Series']);
    app.online();
    await app.state().retryChange(app.entries().find((e) => e.state === 'failed')!.id);
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual(['Ended', 'Rest']);
  });

  it('nor when that part was moved to another calendar before it was sent', async () => {
    const app = await splitOffline();
    app.offline();
    await app.state().moveObject(app.rest, app.cal('home').id, ics('r', 'Rest'), 'r');
    await app.sync().catch(() => {});
    app.fake.before = (call) => {
      if (call.startsWith('putObject create')) throw new app.BackendError('forbidden', 'No', { status: 403 });
    };
    await app.sync();
    expect(app.onServer()).toEqual(['Series']);
    app.online();
    await app.state().retryChange(app.entries().find((e) => e.state === 'failed')!.id);
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual(['Ended']);
    expect(app.onServer('home')).toEqual(['Rest']);
  });

  it('and discarding that part leaves the series whole', async () => {
    const app = await splitOffline();
    app.fake.before = (call) => {
      if (call.startsWith('putObject create')) throw new app.BackendError('forbidden', 'No', { status: 403 });
    };
    await app.sync();
    app.online();
    await app.state().discardChange(app.entries().find((e) => e.state === 'failed')!.id);
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.titles()).toEqual(['Series']);
    expect(app.onServer()).toEqual(['Series']);
  });
});
