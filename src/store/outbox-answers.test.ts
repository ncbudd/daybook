// @vitest-environment jsdom
// Daybook: sends whose answer was lost, starts after the app was stopped half-way, and syncs that come in between.
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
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
  // The only copy of the app, as on the phone (lib/instance.ts).
  (await import('@/lib/instance')).claimInstance({ locks: null, onWaiting: () => {} });
  const data = await import('./data');
  const outbox = await import('./outbox');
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
type App = Awaited<ReturnType<typeof boot>>;

/** The next write is stored, but the connection drops before its answer is here. */
function loseAnswer(app: App) {
  app.fake.after = () => {
    app.fake.after = undefined;
    app.offline();
    throw new app.BackendError('network', 'The answer is lost');
  };
}

/** From here on the server keeps items in words of its own, as most do. */
function reword(app: App) {
  const server = app.fake as unknown as { write: (stored: unknown, url: string, data: string) => unknown };
  const write = server.write.bind(app.fake);
  server.write = (stored, url, data) => write(stored, url, data.replace('BEGIN:VEVENT\r\n', 'BEGIN:VEVENT\r\nX-SERVER-NOTE:1\r\n'));
}

const etagOf = (app: App, url: string) => app.state().objects[app.cal().id][url].etag;

describe('a save that arrived, but whose answer was lost', () => {
  it('is no conflict with itself on a server that words items its own way', async () => {
    const app = await ready();
    reword(app);
    await app.sync();
    loseAnswer(app);
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'Once') }]);
    await app.sync().catch(() => {});
    app.online();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual(['Once']);
    expect(app.titles()).toEqual(['Once']);
  });

  it('is no conflict with a further edit made before the connection came back', async () => {
    const app = await ready();
    await app.sync();
    loseAnswer(app);
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'First') }]);
    await app.state().applyOps([{ type: 'update', url, etag: '', data: ics('a', 'Second') }]);
    await app.sync().catch(() => {});
    app.online();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual(['Second']);
    expect(app.titles()).toEqual(['Second']);
  });

  it('nor with a delete', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Old'));
    await app.sync();
    loseAnswer(app);
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'New') }]);
    await app.state().applyOps([{ type: 'delete', url, etag: '' }]);
    await app.sync().catch(() => {});
    app.online();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual([]);
  });

  it('is one with what another device made of it since', async () => {
    const app = await ready();
    await app.sync();
    loseAnswer(app);
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'First') }]);
    await app.state().applyOps([{ type: 'update', url, etag: '', data: ics('a', 'Second') }]);
    await app.sync().catch(() => {});
    app.fake.seed('work', 'a', ics('a', 'Theirs'));
    app.online();
    await app.sync();
    expect(app.entries()).toMatchObject([{ state: 'conflict' }]);
    expect(app.onServer()).toEqual(['Theirs']);
  });

  it('does not bring an item back that was deleted while it was on its way', async () => {
    const app = await ready();
    await app.sync();
    let drop = () => {};
    app.fake.after = async () => {
      await new Promise<void>((resolve) => (drop = resolve));
      throw new app.BackendError('network', 'The answer is lost');
    };
    const saving = app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'Changed my mind') }]);
    await vi.waitFor(() => expect(app.onServer()).toEqual(['Changed my mind']));
    app.fake.after = undefined;
    await app.state().applyOps([{ type: 'delete', url: 'fake://work/a.ics', etag: '' }]);
    drop();
    await saving;
    await app.sync();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.titles()).toEqual([]);
    expect(app.onServer()).toEqual([]);
  });
});

describe('an item locked on the server for the moment (423)', () => {
  it('is sent with the next sync, without a question', async () => {
    const app = await ready();
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'Dentist') }]);
    app.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new app.BackendError('other', 'Locked', { status: 423 });
    };
    await app.sync();
    expect(app.entries()).toMatchObject([{ state: 'pending' }]);
    app.online();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual(['Dentist']);
  });
});

describe('a change that was stored but could not be read back', () => {
  it('can be edited again at once: its old etag is not used for that', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Old'));
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'First') }]);
    app.online();
    const put = app.fake.putObject.bind(app.fake);
    vi.spyOn(app.fake, 'putObject').mockImplementationOnce(async (...args) => {
      await put(...args);
      return null;
    });
    // The sync that is to read it does not get through.
    app.fake.before = (call) => {
      if (call === 'listCalendars') throw new app.BackendError('network', 'No connection');
    };
    await app.sync().catch(() => {});
    expect(app.entries()).toEqual([]);
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'Second') }]);
    expect(app.onServer()).toEqual(['Second']);
  });
});

describe('a sync that ends in the middle of a move', () => {
  it('does not put the item back where it is being taken from', async () => {
    const app = await ready();
    // One UID per account: the original goes first, then the copy is stored.
    Object.assign((app.fake as unknown as { options: object }).options, { uniqueUids: true });
    app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
    const url = app.fake.seed('work', 'a', ics('a', 'Dentist'));
    await app.sync();
    let answer = () => {};
    app.fake.after = (call) => (call.startsWith('deleteObject') ? new Promise<void>((resolve) => (answer = resolve)) : undefined);
    const move = app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await vi.waitFor(() => expect(app.onServer('work')).toEqual([]));
    await app.sync();
    // What a sync leaves to be done after it is done by then.
    await new Promise((resolve) => setTimeout(resolve, 50));
    answer();
    await move;
    app.fake.after = undefined;
    await app.sync();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect([app.onServer('work'), app.onServer('home')]).toEqual([[], ['Dentist']]);
    expect([app.titles('work'), app.titles('home')]).toEqual([[], ['Dentist']]);
    expect(await app.storage.loadObjects('pending-restore')).toEqual([]);
  });
});

describe('a gateway that gives up (504) on a write the server has done', () => {
  /** The next call that starts with `call` is done, and answered 504. */
  const timeOut = (app: App, call: string) => {
    app.fake.after = (made) => {
      if (!made.startsWith(call)) return;
      app.fake.after = undefined;
      throw new app.BackendError('other', 'Gateway timeout', { status: 504 });
    };
  };

  it.each([false, true])('does not lose an item that is moved (one UID per account: %s)', async (uniqueUids) => {
    const app = await ready();
    Object.assign((app.fake as unknown as { options: object }).options, { uniqueUids });
    app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
    const url = app.fake.seed('work', 'a', ics('a', 'Dentist'));
    await app.sync();
    timeOut(app, 'deleteObject');
    await app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await app.sync();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect([app.onServer('work'), app.onServer('home')]).toEqual([[], ['Dentist']]);
    expect([app.titles('work'), app.titles('home')]).toEqual([[], ['Dentist']]);
  });

  it('keeps an edit, and asks nothing about it', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Old'));
    await app.sync();
    timeOut(app, 'putObject');
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'New') }]);
    expect(app.titles()).toEqual(['New']);
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.titles()).toEqual(['New']);
  });
});

describe('a new item that turned out to be on the server already, deleted here', () => {
  /** The same invitation added from its file on both devices, here without a connection. */
  async function added() {
    const app = await ready();
    await app.sync();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'Mine') }]);
    app.fake.seed('work', 'a', ics('a', 'Theirs'));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await app.sync();
    expect(app.entries()).toMatchObject([{ kind: 'create', state: 'conflict' }]);
    await app.state().applyOps([{ type: 'delete', url, etag: '' }]);
    return app;
  }

  it('asks what is to become of the one on the server, instead of hiding it', async () => {
    const app = await added();
    await app.sync();
    expect(app.entries()).toMatchObject([{ kind: 'delete', state: 'conflict' }]);
    await app.state().resolveConflict(app.entries()[0].id, 'theirs');
    expect(app.titles()).toEqual(['Theirs']);
  });

  it('deletes it there when that is what the user wants', async () => {
    const app = await added();
    await app.state().resolveConflict(app.entries()[0].id, 'mine');
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual([]);
  });
});

describe('the app stopped half-way', () => {
  it('does not take a change no server answered for as saved, also when another save of the calendar came after it: it waits', async () => {
    const app = await ready();
    const edited = app.fake.seed('work', 'a', ics('a', 'Old'));
    const deleted = app.fake.seed('work', 'd', ics('d', 'Still there'));
    await app.sync();
    // These never reach the server, and nothing ever answers.
    app.fake.before = (call) => (/\/(a|d|n)\.ics/.test(call) ? new Promise<void>(() => {}) : undefined);
    void app.state().applyOps([{ type: 'update', url: edited, etag: etagOf(app, edited), data: ics('a', 'New') }]);
    void app.state().applyOps([{ type: 'delete', url: deleted, etag: etagOf(app, deleted) }]);
    void app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'Never sent') }]);
    await vi.waitFor(() => expect(app.titles()).toEqual(['Never sent', 'New']));
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'b', data: ics('b', 'Saved') }]);
    await vi.waitFor(async () => expect(((await app.storage.loadObjects(app.cal().id)) ?? []).map((o) => title(o.data))).toContain('Saved'));

    expect((await app.storage.loadObjects(app.cal().id))!.map((o) => title(o.data)).sort()).toEqual(['Old', 'Saved', 'Still there']);
    app.online();
    const again = await boot(app.fake);
    expect(again.titles()).toEqual(['Never sent', 'New', 'Saved']);
    expect(again.entries().map((e) => e.kind).sort()).toEqual(['create', 'delete', 'update']);
    await again.sync();
    expect(again.onServer()).toEqual(['Never sent', 'New', 'Saved']);
    expect(again.titles()).toEqual(again.onServer());
  });

  it('knows a change it kept for later, whichever of its two writes to the disk came through', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Old'));
    await app.sync();
    await vi.waitFor(async () => expect(await app.storage.loadObjects(app.cal().id)).toHaveLength(1));
    const asBefore = await app.storage.loadObjects(app.cal().id);
    app.offline();
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'New') }]);
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'Another') }]);
    await vi.waitFor(async () => expect(await app.storage.loadQueue()).toHaveLength(2));
    await app.sync().catch(() => {});
    await app.storage.saveObjects(app.cal().id, asBefore!);
    const again = await boot(app.fake);
    expect(again.titles()).toEqual(['Another', 'New']);
  });

  it('never keeps the item on disk before the change that is to send it', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Old'));
    await app.sync();
    await vi.waitFor(async () => expect(await app.storage.loadObjects(app.cal().id)).toHaveLength(1));
    app.offline();
    const writes: string[] = [];
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      writes.push(String(key));
      return put.call(this, value, key);
    });
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'New') }]);
    await vi.waitFor(() => expect(writes).toContain(app.cal().id));
    expect(writes.indexOf('outbox')).toBeGreaterThanOrEqual(0);
    expect(writes.indexOf('outbox')).toBeLessThan(writes.indexOf(app.cal().id));
  });
});

describe('a start without the copy of a calendar on disk', () => {
  it.each(['is missing', 'cannot be read'])('that %s: an item added before the first sync does not keep the others away', async (how) => {
    const first = await ready();
    first.fake.seed('work', 'a', ics('a', 'Dentist'));
    first.fake.seed('work', 'b', ics('b', 'Dinner'));
    await first.sync();
    const id = first.cal().id;
    await vi.waitFor(async () => expect(await first.storage.loadObjects(id)).toHaveLength(2));
    if (how === 'is missing') await first.storage.deleteObjects(id);
    else {
      const get = IDBObjectStore.prototype.get;
      vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
        if (key === id) throw new DOMException('Internal error', 'UnknownError');
        return get.call(this, key);
      });
    }
    const app = await boot(first.fake);
    expect(app.titles()).toEqual([]);
    await app.state().applyOps([{ type: 'create', calendarId: id, uid: 'c', data: ics('c', 'Cinema') }]);
    await app.sync();
    expect(app.titles()).toEqual(['Cinema', 'Dentist', 'Dinner']);
  });
});

describe('an item moved right after it was edited', () => {
  it.each([false, true])('moves, the edit still on its way: that is no change made elsewhere (one UID per account: %s)', async (uniqueUids) => {
    const app = await ready();
    Object.assign((app.fake as unknown as { options: object }).options, { uniqueUids });
    app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
    const url = app.fake.seed('work', 'a', ics('a', 'Dentist'));
    await app.sync();
    const edit = app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'Later') }]);
    const move = app.state().moveObject(url, app.cal('home').id, ics('a', 'Later'), 'a');
    await edit;
    await move;
    await app.sync();
    expect([app.onServer('work'), app.onServer('home')]).toEqual([[], ['Later']]);
    expect([app.titles('work'), app.titles('home')]).toEqual([[], ['Later']]);
  });

  it('with a change another device made meanwhile, not over it', async () => {
    const app = await ready();
    app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
    const url = app.fake.seed('work', 'a', ics('a', 'Dentist'));
    await app.sync();
    app.fake.after = (call) => {
      if (!call.startsWith('putObject create')) return;
      app.fake.after = undefined;
      app.fake.seed('work', 'a', ics('a', 'Theirs'));
    };
    await app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await app.sync();
    expect([app.onServer('work'), app.onServer('home')]).toEqual([[], ['Theirs']]);
    expect([app.titles('work'), app.titles('home')]).toEqual([[], ['Theirs']]);
  });
});

describe('a new item the server refuses, deleted here while it was on its way', () => {
  it.each([{ status: 403 }, { status: 403, uidConflict: true }])('is gone, with nothing to ask about (%o)', async (answer) => {
    const app = await ready();
    await app.sync();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'New') }]);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    let refuse = () => {};
    app.fake.before = (call) =>
      call.startsWith('putObject') ? new Promise<void>((_, reject) => (refuse = () => reject(new app.BackendError('forbidden', 'No', answer)))) : undefined;
    const sync = app.sync();
    await vi.waitFor(() => expect(app.fake.calls.some((call) => call.startsWith('putObject'))).toBe(true));
    await app.state().applyOps([{ type: 'delete', url, etag: '' }]);
    refuse();
    await sync;
    app.fake.before = undefined;
    expect(app.entries()).toEqual([]);
    expect(app.titles()).toEqual([]);
  });
});

describe('a new item moved while it was still being saved', () => {
  it.each([false, true])('arrives where it was moved to, once (one UID per account: %s)', async (uniqueUids) => {
    const app = await ready();
    Object.assign((app.fake as unknown as { options: object }).options, { uniqueUids });
    app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
    await app.sync();
    let arrive = () => {};
    app.fake.before = (call) => {
      if (!call.startsWith('putObject create fake://work')) return undefined;
      app.fake.before = undefined;
      return new Promise<void>((resolve) => (arrive = resolve));
    };
    const save = app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'New') }]);
    await vi.waitFor(() => expect(app.titles()).toEqual(['New']));
    const [url] = Object.keys(app.state().objects[app.cal().id]);
    const move = app.state().moveObject(url, app.cal('home').id, ics('n', 'New'), 'n');
    await vi.waitFor(() => expect([app.titles('work'), app.titles('home')]).toEqual([[], ['New']]));
    await new Promise((resolve) => setTimeout(resolve, 30));
    arrive();
    await save;
    await move;
    await app.sync();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect([app.onServer('work'), app.onServer('home')]).toEqual([[], ['New']]);
    expect([app.titles('work'), app.titles('home')]).toEqual([[], ['New']]);
  });
});

describe('a change kept for later', () => {
  it('is only said to be saved on this device when it is', async () => {
    const app = await ready();
    await app.sync();
    app.offline();
    const told: [string | undefined, boolean][] = [];
    app.onQueued((entry, stored) => told.push([title(entry.data), stored]));
    const full = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'With a full disk') }]);
    await vi.waitFor(() => expect(told).toEqual([['With a full disk', false]]));
    full.mockRestore();
    // It is still sent, while the app runs.
    expect(app.titles()).toEqual(['With a full disk']);
    app.online();
    await app.sync().catch(() => {});
    await app.sync();
    expect(app.onServer()).toEqual(['With a full disk']);
    app.offline();
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'b', data: ics('b', 'With room') }]);
    await vi.waitFor(() => expect(told).toContainEqual(['With room', true]));
  });
});
