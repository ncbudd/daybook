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
    // One begun without the connection may still be running.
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

describe('outbox: moves and splits given up (review 2026-12-21)', () => {
  type App = Awaited<ReturnType<typeof boot>>;
  /** The server refuses creates that match, or answers them with another status. */
  const refuse = (app: App, match: string, status = 403) => {
    app.fake.before = (call) => {
      if (call.startsWith(match)) throw new app.BackendError(status === 403 ? 'forbidden' : 'other', `Answered ${status}`, { status });
    };
  };
  const failed = (app: App) => app.entries().find((e) => e.state === 'failed')!;
  /** Nothing waits, and the item is on the server once, shown where it is. */
  const onceIn = (app: App, where: string, others: string[]) => {
    expect(app.entries()).toEqual([]);
    expect(app.onServer(where)).toEqual(['Dentist']);
    expect(app.titles(where)).toEqual(['Dentist']);
    for (const o of others) {
      expect(app.onServer(o)).toEqual([]);
      expect(app.titles(o)).toEqual([]);
    }
  };

  /** One UID per account: the original made room, then the copy was refused. */
  async function roomMade() {
    const app = await movedOffline({ uniqueUids: true });
    let creates = 0;
    app.fake.before = (call) => {
      if (call.startsWith('putObject create fake://home/') && ++creates > 1) throw new app.BackendError('forbidden', 'No', { status: 403 });
    };
    await app.sync();
    expect(app.onServer('work')).toEqual([]);
    expect(failed(app)).toBeTruthy();
    return app;
  }

  it('from a calendar on the device: the refused copy discarded puts the item back there', async () => {
    const app = await ready();
    await app.sync();
    const local = await app.state().createCalendar(app.LOCAL_ACCOUNT_ID, { name: 'Here', color: '#336699', components: ['VEVENT', 'VTODO'] });
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: local.id, uid: 'a', data: ics('a', 'Dentist') }]);
    app.offline();
    await app.state().moveObject(url, app.cal('work').id, ics('a', 'Dentist'), 'a');
    await app.sync().catch(() => {});
    refuse(app, 'putObject create');
    await app.sync();
    await app.state().discardChange(failed(app).id);
    expect(app.entries()).toEqual([]);
    expect(app.titles('work')).toEqual([]);
    expect(Object.values(app.state().objects[local.id]).map((o) => title(o.data))).toEqual(['Dentist']);
  });

  it.each([500, 503, 403])('the put-back refused with %i too: the next sync does it', async (status) => {
    const app = await roomMade();
    refuse(app, 'putObject create', status);
    await app.state().discardChange(failed(app).id).catch(() => {});
    const again = await boot(app.fake);
    app.fake.before = undefined;
    await again.sync();
    await vi.waitFor(() => expect(again.onServer('work')).toEqual(['Dentist']));
    await again.sync();
    onceIn(again, 'work', ['home']);
  });

  it('the target calendar deleted after the original made room: the original goes back', async () => {
    const app = await roomMade();
    app.online();
    await app.state().deleteCalendar(app.cal('home').id);
    await app.sync();
    onceIn(app, 'work', []);
  });

  it('the refused copy moved on to a third calendar and refused there: discarding puts the original back', async () => {
    const app = await roomMade();
    app.fake.addCalendar('third', { components: ['VEVENT', 'VTODO'] });
    await app.sync();
    refuse(app, 'putObject create fake://third/');
    const [copy] = Object.keys(app.state().objects[app.cal('home').id]);
    app.offline();
    await app.state().moveObject(copy, app.cal('third').id, ics('a', 'Dentist'), 'a');
    await app.sync().catch(() => {});
    refuse(app, 'putObject create fake://third/');
    await app.sync();
    await app.state().discardChange(failed(app).id);
    await app.sync();
    onceIn(app, 'work', ['home', 'third']);
  });

  it.each([true, false])('the unsent copy deleted and brought back by an undo, then refused (deleted for good in between: %s)', async (sent) => {
    const app = await movedOffline({ uniqueUids: false });
    const [copy] = Object.keys(app.state().objects[app.cal('home').id]);
    if (!sent) app.offline();
    // Undo needs the item's own URL: deleted, then made again.
    if (sent) {
      app.fake.before = undefined;
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    }
    await app.state().applyOps([{ type: 'delete', url: copy, etag: '' }]);
    if (sent) {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
      await app.sync();
      expect(app.onServer('work')).toEqual([]);
    }
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await app.state().applyOps([{ type: 'create', calendarId: app.cal('home').id, uid: 'a', data: ics('a', 'Dentist') }]);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    refuse(app, 'putObject');
    await app.sync();
    if (!sent) expect(app.onServer('work')).toEqual(['Dentist']);
    app.fake.before = undefined;
    await app.state().discardChange(failed(app).id);
    await app.sync();
    onceIn(app, 'work', ['home']);
  });

  it('a copy that waited and is refused at once still holds the delete of the original', async () => {
    const app = await movedOffline({ uniqueUids: false });
    await app.sync();
    onceIn(app, 'home', ['work']);
    // Back to where it came from, over a delete of it whose answer never came.
    app.fake.after = (call) => {
      if (call.startsWith('deleteObject')) throw new app.BackendError('network', 'The answer is lost');
    };
    const [there] = Object.keys(app.state().objects[app.cal('home').id]);
    await app.state().moveObject(there, app.cal('work').id, ics('a', 'Dentist'), 'a');
    expect(app.entries()).toMatchObject([{ kind: 'delete', stalled: true }]);
    app.fake.after = undefined;
    refuse(app, 'putObject');
    const [back] = Object.keys(app.state().objects[app.cal('work').id]);
    await app.state().moveObject(back, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await app.sync().catch(() => {});
    expect(app.onServer('work')).toEqual(['Dentist']);
    app.fake.before = undefined;
    await app.state().discardChange(failed(app).id);
    await app.sync();
    onceIn(app, 'work', ['home']);
  });

  it('one UID per account, the answer to the delete lost: the copy discarded puts the original back', async () => {
    const app = await ready();
    app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
    const url = app.fake.seed('work', 'a', ics('a', 'Dentist'));
    await app.sync();
    app.fake.after = (call) => {
      if (!call.startsWith('deleteObject')) return;
      app.offline();
      throw new app.BackendError('network', 'The answer is lost');
    };
    await app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await app.sync().catch(() => {});
    expect(app.onServer('work')).toEqual([]);
    await app.state().discardChange(app.entries().find((e) => e.kind === 'create')!.id);
    await app.sync().catch(() => {});
    app.fake.after = undefined;
    app.online();
    await app.sync();
    await app.sync();
    onceIn(app, 'work', ['home']);
  });

  it('a delete to make room that fails once (503) is tried again with the copy', async () => {
    const app = await movedOffline({ uniqueUids: true });
    refuse(app, 'deleteObject', 503);
    await app.sync();
    expect(app.entries().map((e) => e.state)).toEqual(['pending', 'pending']);
    app.fake.before = undefined;
    await app.sync();
    onceIn(app, 'home', ['work']);
  });

  it('a delete to make room that is refused leaves a copy that can be discarded', async () => {
    const app = await movedOffline({ uniqueUids: true });
    refuse(app, 'deleteObject', 403);
    await app.sync();
    app.fake.before = undefined;
    await app.state().discardChange(app.entries().find((e) => e.kind === 'create')!.id);
    await app.sync();
    onceIn(app, 'work', ['home']);
  });

  it('a series never sent stays when the part split off it is refused and discarded', async () => {
    const app = await ready();
    await app.sync();
    app.offline();
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 's', data: ics('s', 'Series') }]);
    await app.state().applyOps([
      { type: 'update', url, etag: '', data: ics('s', 'Ended') },
      { type: 'create', calendarId: app.cal().id, uid: 'r', data: ics('r', 'Rest') },
    ]);
    await app.sync().catch(() => {});
    refuse(app, 'putObject create fake://work/r');
    // One begun without the connection may still be running.
    await app.sync().catch(() => {});
    await app.sync();
    await app.state().discardChange(failed(app).id);
    app.online();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual(['Ended']);
    expect(app.titles()).toEqual(['Ended']);
  });

  it('two dates of a repeating task done offline, one record refused and discarded: the task still moves on', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 't', ics('t', 'First date'));
    await app.sync();
    app.offline();
    const etag = app.state().objects[app.cal().id][url].etag;
    for (const n of ['1', '2']) {
      await app.state().applyOps([
        { type: 'update', url, etag, data: ics('t', `After ${n}`) },
        { type: 'create', calendarId: app.cal().id, uid: `r${n}`, data: ics(`r${n}`, `Record ${n}`) },
      ]);
    }
    await app.sync().catch(() => {});
    refuse(app, 'putObject create fake://work/r1');
    // One begun without the connection may still be running.
    await app.sync().catch(() => {});
    await app.sync();
    expect(app.onServer()).toEqual(['First date', 'Record 2']);
    await app.state().discardChange(failed(app).id);
    app.online();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual(['After 2', 'Record 2']);
  });
});

describe('outbox: a copy given up while its answer was lost (2026-12-21)', () => {
  /** A move whose copy arrives while the connection drops: here it still waits. */
  async function halfArrived() {
    const app = await boot();
    Object.assign((app.fake as unknown as { options: object }).options, { uniqueUids: false });
    app.fake.addCalendar('work', { components: ['VEVENT', 'VTODO'] });
    app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
    const url = app.fake.seed('work', 'a', ics('a', 'Dentist'));
    await app.sync();
    app.fake.after = (call) => {
      if (!call.startsWith('putObject create')) return;
      app.offline();
      throw new app.BackendError('network', 'The answer is lost');
    };
    await app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await app.sync().catch(() => {});
    app.fake.after = undefined;
    expect(app.onServer('home')).toEqual(['Dentist']);
    expect(app.onServer('work')).toEqual(['Dentist']);
    return { ...app, url, copy: app.entries().find((e) => e.kind === 'create')! };
  }

  /** Discards the copy with no connection; the sync that asks for then has failed when this ends. */
  const discard = async (app: Awaited<ReturnType<typeof halfArrived>>) => {
    await app.state().discardChange(app.copy.id);
    await app.sync().catch(() => {});
  };

  /** The item is where it was, there only, and nothing waits. */
  const onceIn = (app: Awaited<ReturnType<typeof boot>>) => {
    expect(app.entries()).toEqual([]);
    expect([app.onServer('work'), app.onServer('home')]).toEqual([['Dentist'], []]);
    expect([app.titles('work'), app.titles('home')]).toEqual([['Dentist'], []]);
  };

  it('discarded without a connection: the copy goes with the next sync, the original stays', async () => {
    const app = await halfArrived();
    await discard(app);
    expect(app.entries()).toEqual([]);
    expect(app.titles('home')).toEqual([]);
    app.online();
    await app.sync();
    onceIn(app);
    await app.sync();
    onceIn(app);
  });

  it('also after the app was closed in between', async () => {
    const app = await halfArrived();
    await discard(app);
    const again = await boot(app.fake);
    app.online();
    await again.sync();
    await again.sync();
    onceIn(again);
  });

  it('stays when the original is gone by then: it is the only one', async () => {
    const app = await halfArrived();
    await discard(app);
    app.online();
    await app.fake.deleteObject(app.url);
    await app.sync();
    await app.sync();
    expect(app.onServer('home')).toEqual(['Dentist']);
    expect(app.titles('home')).toEqual(['Dentist']);
  });

  it('stays when it was changed there meanwhile', async () => {
    const app = await halfArrived();
    await discard(app);
    app.online();
    app.fake.seed('home', 'a', ics('a', 'Dentist on Friday'));
    await app.sync();
    await app.sync();
    expect(app.onServer('home')).toEqual(['Dentist on Friday']);
    expect(app.onServer('work')).toEqual(['Dentist']);
  });

  it('stays when the item was moved there again', async () => {
    const app = await halfArrived();
    await discard(app);
    app.online();
    await app.fake.deleteObject(app.copy.url);
    await app.sync();
    await app.state().moveObject(app.url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await app.sync();
    await app.sync();
    expect(app.onServer('home')).toEqual(['Dentist']);
    expect(app.onServer('work')).toEqual([]);
  });

  it('a new item given up before it arrived, then made again, stays', async () => {
    const app = await ready();
    await app.sync();
    app.offline();
    const create = { type: 'create' as const, calendarId: app.cal().id, uid: 'n', data: ics('n', 'Lunch') };
    await app.state().applyOps([create]);
    await app.sync().catch(() => {});
    await app.state().discardChange(app.entries()[0].id);
    await app.sync().catch(() => {});
    app.online();
    await app.state().applyOps([create]);
    await app.sync();
    await app.sync();
    expect(app.onServer()).toEqual(['Lunch']);
    expect(app.titles()).toEqual(['Lunch']);
  });

  it('a refused removal is tried again with the next sync', async () => {
    const app = await halfArrived();
    await discard(app);
    app.fake.before = (call) => {
      if (call.startsWith('deleteObject')) throw new app.BackendError('other', 'Busy', { status: 503 });
    };
    await app.sync();
    expect(app.onServer('home')).toEqual(['Dentist']);
    app.online();
    await app.sync();
    onceIn(app);
  });
});
