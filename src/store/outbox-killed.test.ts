// @vitest-environment jsdom
// Daybook: the app stopped (swiped away, reloaded) while a change was on its way to the server. What the user did must
// not be gone with it: it is sent at the next start, once, whether or not the server got it the first time.
import { IDBDatabase, IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeBackend } from '@/lib/backend/fake';
import { createEventIcs } from '@/lib/ical/events';

vi.setConfig({ testTimeout: 30_000 });

const USER = 'user1';
const SERVER = { id: USER, kind: 'caldav' as const, name: 'Server', serverUrl: 'https://dav.example.org/', username: 'me', password: 'secret', useProxy: false };

const ics = (uid: string, title: string) =>
  createEventIcs({ uid, title, description: '', location: '', start: new Date(2026, 10, 12, 9, 0), end: new Date(2026, 10, 12, 10, 0), allDay: false, timezone: 'America/New_York', alarms: [], busy: true, attendees: [], categories: [] });
const title = (data: string) => /^SUMMARY:(.*)$/m.exec(data)?.[1].trim();

type App = Awaited<ReturnType<typeof boot>>;

/** The app starting over whatever the device keeps; `alone`: no other copy of it can be running (lib/instance.ts). */
async function boot(server?: FakeBackend, { alone = true } = {}) {
  vi.resetModules();
  const { claimInstance } = await import('@/lib/instance');
  if (alone) claimInstance({ locks: null, onWaiting: () => {} });
  const { useData } = await import('./data');
  const { outboxEntries } = await import('./outbox');
  const { registerBackend, BackendError } = await import('@/lib/backend');
  const storage = await import('@/lib/storage');
  const { FakeBackend } = await import('@/lib/backend/fake');
  const fake = server ?? new FakeBackend();
  let running = true;
  // A copy of the app that was stopped gets no answer any more, and sends nothing.
  const answers = new Proxy(fake, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== 'function') return value;
      if (key === 'objectUrl') return value.bind(target);
      return (...args: unknown[]) => {
        if (!running) return new Promise(() => {});
        const result = (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        return new Promise((resolve, reject) =>
          result.then(
            (v) => running && resolve(v),
            (err: { code?: string; status?: number; uidConflict?: boolean; message: string }) =>
              running && reject(err.code ? new BackendError(err.code as 'network', err.message, { status: err.status, uidConflict: err.uidConflict }) : err),
          ),
        );
      };
    },
  });
  registerBackend('caldav', () => answers);
  await useData.getState().init();
  useData.setState((s) => ({ accounts: [...s.accounts.filter((a) => a.id !== USER), SERVER] }));
  const state = () => useData.getState();
  const cal = (remoteId = 'work') => state().calendars.find((c) => c.remoteId === remoteId)!;
  const titles = (remoteId = 'work') => Object.values(state().objects[cal(remoteId)?.id] ?? {}).map((o) => title(o.data)).sort();
  const onServer = (remoteId = 'work') => [...fake.calendars.get(remoteId)!.objects.values()].map((o) => title(o.data)).sort();
  return { useData, storage, fake, BackendError, state, cal, titles, onServer, entries: outboxEntries, sync: () => state().syncAccount(USER), stop: () => void (running = false) };
}

const etagOf = (app: App, url: string) => Object.values(app.state().objects).map((map) => map[url]).find(Boolean)!.etag;

/** What a change needs to get to the disk, and nothing longer. */
const moment = () => new Promise((resolve) => setTimeout(resolve, 30));

/**
 * The next call that starts with `call` hangs, before the server has done it
 * or after. Resolves once it does.
 */
function hang(app: App, call: string, when: 'before' | 'after'): Promise<void> {
  return new Promise((resolve) => {
    app.fake[when] = (made) => {
      if (!made.startsWith(call)) return undefined;
      app.fake[when] = undefined;
      resolve();
      return new Promise<void>(() => {});
    };
  });
}

/** Stops the app and starts it again. */
async function restart(app: App): Promise<App> {
  await moment();
  app.stop();
  app.fake.before = undefined;
  app.fake.after = undefined;
  return boot(app.fake);
}

/** Two syncs, after which nothing may be left to do or to ask. */
async function settled(app: App) {
  await app.sync();
  await moment();
  await app.sync();
  expect(app.entries()).toEqual([]);
  expect(app.titles('work')).toEqual(app.onServer('work'));
  expect(app.titles('home')).toEqual(app.onServer('home'));
  // Nor is anything left behind for the start after this one.
  await moment();
  app.stop();
  const again = await boot(app.fake);
  expect(again.entries()).toEqual([]);
}

async function start(options: { uniqueUids?: boolean } = {}) {
  const app = await boot();
  Object.assign((app.fake as unknown as { options: object }).options, options);
  app.fake.addCalendar('work', { components: ['VEVENT', 'VTODO'] });
  app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
  const url = app.fake.seed('work', 'a', ics('a', 'Dentist'));
  await app.sync();
  await moment();
  return { app, url };
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(['before', 'after'] as const)('the app stopped %s the server did what it was sent', (when) => {
  it('a new event', async () => {
    const { app } = await start();
    const hung = hang(app, 'putObject', when);
    void app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'Cinema') }]);
    await hung;
    expect(app.titles()).toEqual(['Cinema', 'Dentist']);
    const next = await restart(app);
    expect(next.titles()).toEqual(['Cinema', 'Dentist']);
    await next.sync();
    expect(next.onServer()).toEqual(['Cinema', 'Dentist']);
    await settled(next);
  });

  it('an edit', async () => {
    const { app, url } = await start();
    const hung = hang(app, 'putObject', when);
    void app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'Dentist later') }]);
    await hung;
    const next = await restart(app);
    expect(next.titles()).toEqual(['Dentist later']);
    await next.sync();
    expect(next.onServer()).toEqual(['Dentist later']);
    await settled(next);
  });

  it('a delete', async () => {
    const { app, url } = await start();
    const hung = hang(app, 'deleteObject', when);
    void app.state().applyOps([{ type: 'delete', url, etag: etagOf(app, url) }]);
    await hung;
    const next = await restart(app);
    expect(next.titles()).toEqual([]);
    await next.sync();
    expect(next.onServer()).toEqual([]);
    await settled(next);
  });

  it('an edit made over one that was still on its way', async () => {
    const { app, url } = await start();
    const hung = hang(app, 'putObject', when);
    void app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'First') }]);
    await hung;
    void app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'Second') }]);
    const next = await restart(app);
    expect(next.titles()).toEqual(['Second']);
    await next.sync();
    expect(next.onServer()).toEqual(['Second']);
    await settled(next);
  });

  it('a new event deleted again while it was on its way', async () => {
    const { app } = await start();
    const hung = hang(app, 'putObject', when);
    void app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'Cinema') }]);
    await hung;
    const url = Object.keys(app.state().objects[app.cal().id]).find((u) => u.includes('/n.'))!;
    void app.state().applyOps([{ type: 'delete', url, etag: '' }]);
    const next = await restart(app);
    expect(next.titles()).toEqual(['Dentist']);
    await next.sync();
    expect(next.onServer()).toEqual(['Dentist']);
    await settled(next);
  });

  it('a delete undone while it was on its way', async () => {
    const { app, url } = await start();
    const hung = hang(app, 'deleteObject', when);
    void app.state().applyOps([{ type: 'delete', url, etag: etagOf(app, url) }]);
    await hung;
    void app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'Dentist') }]);
    const next = await restart(app);
    expect(next.titles()).toEqual(['Dentist']);
    await next.sync();
    expect(next.onServer()).toEqual(['Dentist']);
    await settled(next);
  });

  it.each([
    ['its copy', 'putObject', false],
    ['its original', 'deleteObject', false],
    ['its original, one UID per account', 'deleteObject', true],
  ] as const)('a move, at %s', async (_, call, uniqueUids) => {
    const { app, url } = await start({ uniqueUids });
    const hung = hang(app, call, when);
    void app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await hung;
    const next = await restart(app);
    expect([next.titles('work'), next.titles('home')]).toEqual([[], ['Dentist']]);
    await next.sync();
    expect([next.onServer('work'), next.onServer('home')]).toEqual([[], ['Dentist']]);
    await settled(next);
  });

  it('a move, at the copy that follows the original (one UID per account)', async () => {
    const { app, url } = await start({ uniqueUids: true });
    let hung = Promise.resolve();
    app.fake.after = (made) => {
      if (made.startsWith('deleteObject')) hung = hang(app, 'putObject', when);
      return undefined;
    };
    void app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await vi.waitFor(() => expect(app.onServer('work')).toEqual([]));
    await hung;
    const next = await restart(app);
    expect([next.titles('work'), next.titles('home')]).toEqual([[], ['Dentist']]);
    await next.sync();
    expect([next.onServer('work'), next.onServer('home')]).toEqual([[], ['Dentist']]);
    await settled(next);
  });

  it('an edit, with a move of the same item begun behind it', async () => {
    const { app, url } = await start();
    const hung = hang(app, 'putObject update', when);
    void app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'Later') }]);
    await hung;
    const copying = hang(app, 'putObject create', when);
    void app.state().moveObject(url, app.cal('home').id, ics('a', 'Later'), 'a');
    await copying;
    const next = await restart(app);
    expect([next.titles('work'), next.titles('home')]).toEqual([[], ['Later']]);
    await next.sync();
    expect([next.onServer('work'), next.onServer('home')]).toEqual([[], ['Later']]);
    await settled(next);
  });

  it('both parts of a series that is split', async () => {
    const { app, url } = await start();
    const hung = hang(app, 'putObject', when);
    void app.state().applyOps([
      { type: 'update', url, etag: etagOf(app, url), data: ics('a', 'Until today') },
      { type: 'create', calendarId: app.cal().id, uid: 'b', data: ics('b', 'From today') },
    ]);
    await hung;
    const next = await restart(app);
    expect(next.titles()).toEqual(['From today', 'Until today']);
    await next.sync();
    expect(next.onServer()).toEqual(['From today', 'Until today']);
    await settled(next);
  });

  it('a change that had waited, edited again after the start', async () => {
    const { app, url } = await start();
    app.fake.before = () => {
      throw new app.BackendError('network', 'No connection');
    };
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'First') }]);
    app.fake.before = undefined;
    const hung = hang(app, 'putObject', when);
    void app.sync().catch(() => {});
    await hung;
    const next = await restart(app);
    await next.state().applyOps([{ type: 'update', url, etag: etagOf(next, url), data: ics('a', 'Second') }]);
    await settled(next);
    expect(next.onServer()).toEqual(['Second']);
  });

  it('a new event that had waited, deleted after the start', async () => {
    const { app } = await start();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'Cinema') }]);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const hung = hang(app, 'putObject', when);
    void app.sync().catch(() => {});
    await hung;
    const next = await restart(app);
    await next.state().applyOps([{ type: 'delete', url, etag: '' }]);
    await settled(next);
    expect(next.onServer()).toEqual(['Dentist']);
  });
});

describe('changes of one item, the app stopped between them', () => {
  it('an edit that failed after a move of the item was begun', async () => {
    const { app, url } = await start();
    let fail = () => {};
    app.fake.before = (call) => {
      if (call.startsWith('putObject update')) return new Promise<void>((_, reject) => (fail = () => reject(new app.BackendError('network', 'No connection'))));
      if (call.startsWith('putObject create')) return new Promise<void>(() => {});
      return undefined;
    };
    void app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'Later') }]);
    await moment();
    void app.state().moveObject(url, app.cal('home').id, ics('a', 'Later'), 'a');
    await moment();
    fail();
    const next = await restart(app);
    expect([next.titles('work'), next.titles('home')]).toEqual([[], ['Later']]);
    await settled(next);
    expect([next.onServer('work'), next.onServer('home')]).toEqual([[], ['Later']]);
  });

  it('two made in the same moment', async () => {
    const { app } = await start();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    app.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new app.BackendError('network', 'No connection');
    };
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'm', data: ics('m', 'Another') }]);
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'First') }]);
    await app.sync().catch(() => {});
    await app.sync().catch(() => {});
    app.fake.before = undefined;
    const hung = hang(app, 'putObject create fake://work/n.ics', 'before');
    void app.sync().catch(() => {});
    await hung;
    await app.state().applyOps([{ type: 'update', url, etag: '', data: ics('n', 'Second') }]);
    const next = await restart(app);
    clock.mockRestore();
    expect(next.titles()).toContain('Second');
    await settled(next);
    expect(next.onServer()).toEqual(['Another', 'Dentist', 'Second']);
  });

  it('a move, its item deleted after the start before any sync (one UID per account)', async () => {
    const { app, url } = await start({ uniqueUids: true });
    app.fake.after = (made) => {
      if (made.startsWith('deleteObject')) void hang(app, 'putObject', 'before');
      return undefined;
    };
    void app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await vi.waitFor(() => expect(app.onServer('work')).toEqual([]));
    const next = await restart(app);
    const [moved] = Object.values(next.state().objects[next.cal('home').id]);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await next.state().applyOps([{ type: 'delete', url: moved.url, etag: moved.etag }]);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await settled(next);
    expect([next.onServer('work'), next.onServer('home')]).toEqual([[], []]);
  });
});

describe('the app stopped between two of its writes to the disk', () => {
  /** From when `last` says so, nothing more is written. */
  function stopWriting(last: (key: string, value: unknown) => 'write' | 'write, then stop' | 'stop') {
    const put = IDBObjectStore.prototype.put;
    let stopped = false;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      const now = stopped ? 'stop' : last(String(key), value);
      stopped = now !== 'write';
      return put.call(this, value, now === 'stop' ? 'not written' : key);
    });
  }

  it('a new item deleted before it was sent does not turn up again', async () => {
    const { app } = await start();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'Cinema') }]);
    await moment();
    stopWriting((key) => (key === 'outbox' ? 'write, then stop' : 'write'));
    await app.state().applyOps([{ type: 'delete', url, etag: '' }]);
    await moment();
    vi.restoreAllMocks();
    const next = await restart(app);
    expect(next.titles()).toEqual(['Dentist']);
    await settled(next);
  });

  it('an item deleted after a move that was all but done does not either (one UID per account)', async () => {
    const { app, url } = await start({ uniqueUids: true });
    stopWriting((key, value) => (key === 'pending-restore' && !(value as unknown[]).length ? 'stop' : 'write'));
    await app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await moment();
    vi.restoreAllMocks();
    const next = await restart(app);
    const [moved] = Object.values(next.state().objects[next.cal('home').id]);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await next.state().applyOps([{ type: 'delete', url: moved.url, etag: moved.etag }]);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await settled(next);
    expect([next.onServer('work'), next.onServer('home')]).toEqual([[], []]);
  });

  it('a move whose copy has to wait for the original to go is not forgotten (one UID per account)', async () => {
    const { app, url } = await start({ uniqueUids: true });
    stopWriting((key, value) => (key === 'pending-restore' && (value as unknown[]).length ? 'stop' : 'write'));
    const hung = hang(app, 'deleteObject', 'before');
    void app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist at noon'), 'a');
    await hung;
    await moment();
    vi.restoreAllMocks();
    const next = await restart(app);
    await settled(next);
    expect([next.onServer('work'), next.onServer('home')]).toEqual([[], ['Dentist at noon']]);
  });

  it('a move whose original is gone already comes back though its note did not fit on the disk (one UID per account)', async () => {
    const { app, url } = await start({ uniqueUids: true });
    const put = IDBObjectStore.prototype.put;
    let gone = false;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (String(key).startsWith('sending:')) throw new DOMException('Full', 'QuotaExceededError');
      return put.call(this, value, gone ? 'not written' : key);
    });
    let refused = false;
    const hung = new Promise<void>((resolve) => {
      app.fake.after = (call) => {
        if (call.startsWith('deleteObject')) gone = refused = true;
        return undefined;
      };
      app.fake.before = (call) => {
        if (!refused || !call.startsWith('putObject create')) return undefined;
        resolve();
        return new Promise<void>(() => {});
      };
    });
    void app.state().moveObject(url, app.cal('home').id, ics('a', 'Dentist'), 'a');
    await hung;
    await moment();
    vi.restoreAllMocks();
    expect([app.onServer('work'), app.onServer('home')]).toEqual([[], []]);
    const next = await restart(app);
    await next.sync();
    await moment();
    await settled(next);
    expect([next.onServer('work'), next.onServer('home')]).toEqual([['Dentist'], []]);
  });

  it('a change discarded, the server not yet asked what it has: that is what shows from then on', async () => {
    const { app, url } = await start();
    app.fake.before = () => {
      throw new app.BackendError('network', 'No connection');
    };
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'Not after all') }]);
    app.fake.before = undefined;
    const hung = hang(app, 'getObjects', 'before');
    void app.state().discardChange(app.entries()[0].id);
    await hung;
    const next = await restart(app);
    await settled(next);
    expect(next.titles()).toEqual(['Dentist']);
  });
});

describe('the copy on disk after such a start', () => {
  it('knows of a delete that was sent then', async () => {
    const { app, url } = await start();
    const hung = hang(app, 'deleteObject', 'before');
    void app.state().applyOps([{ type: 'delete', url, etag: etagOf(app, url) }]);
    await hung;
    const next = await restart(app);
    await settled(next);
    const last = await boot(app.fake);
    expect(last.titles()).toEqual([]);
    await last.sync();
    expect(last.titles()).toEqual([]);
  });
});

/** The notes on disk of changes on their way. */
const notes = async (app: App) => (await app.storage.loadSending<{ kind: string; url: string }>()).map((n) => n.kind).sort();

describe('the note of a change on its way', () => {
  it('is gone once the change was stored, refused, or waits', async () => {
    const { app, url } = await start();
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'Stored') }]);
    await moment();
    expect(await notes(app)).toEqual([]);

    app.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new app.BackendError('forbidden', 'No', { status: 403 });
    };
    const ops = [
      { type: 'update' as const, url, etag: etagOf(app, url), data: ics('a', 'Refused') },
      { type: 'create' as const, calendarId: app.cal().id, uid: 'b', data: ics('b', 'Refused too') },
    ];
    await expect(app.state().applyOps(ops)).rejects.toThrow();
    await expect(app.state().moveObject(url, app.cal('home').id, ics('a', 'Refused'), 'a')).rejects.toThrow();
    await moment();
    expect(await notes(app)).toEqual([]);

    app.fake.before = () => {
      throw new app.BackendError('network', 'No connection');
    };
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'Waits') }]);
    await app.sync().catch(() => {});
    await moment();
    expect(await notes(app)).toEqual([]);
    expect(await app.storage.loadQueue()).toHaveLength(1);
  });

  it('does not hold up the save: with a disk that never answers it is just as done', async () => {
    const { app, url } = await start();
    const disk = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(
      () => new Proxy({}, { get: () => () => new Proxy({}, { get: () => () => {}, set: () => true }), set: () => true }) as unknown as IDBTransaction,
    );
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'New') }]);
    expect(disk).toHaveBeenCalled();
    disk.mockRestore();
    expect(app.onServer()).toEqual(['New']);
  });

  it('is taken up later when the changes that wait could not be read at the start', async () => {
    const { app } = await start();
    const hung = hang(app, 'putObject', 'before');
    void app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'Cinema') }]);
    await hung;
    const get = IDBObjectStore.prototype.get;
    const broken = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      if (key === 'outbox') throw new DOMException('Internal error', 'UnknownError');
      return get.call(this, key);
    });
    const next = await restart(app);
    expect(next.titles()).toEqual(['Dentist']);
    broken.mockRestore();
    await next.sync();
    await vi.waitFor(() => expect(next.onServer()).toEqual(['Cinema', 'Dentist']));
    await settled(next);
  });

  it('is not kept for calendars on the device', async () => {
    const { app } = await start();
    await app.state().setupLocalDefaults();
    const local = app.state().calendars.find((c) => c.accountId === 'local' && c.components.includes('VEVENT'))!;
    const saved = vi.spyOn(app.storage, 'saveSending');
    const put = vi.spyOn(IDBObjectStore.prototype, 'put');
    await app.state().applyOps([{ type: 'create', calendarId: local.id, uid: 'l', data: ics('l', 'Here') }]);
    expect(saved).not.toHaveBeenCalled();
    expect(put.mock.calls.map(([, key]) => String(key)).filter((key) => key.startsWith('sending:'))).toEqual([]);
  });

  it('goes with its account', async () => {
    const { app } = await start();
    const hung = hang(app, 'putObject', 'before');
    void app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'Cinema') }]);
    await hung;
    await moment();
    expect(await notes(app)).toEqual(['create']);
    await app.state().removeAccount(USER);
    expect(await notes(app)).toEqual([]);
  });

  it('nor does a send that fails after its account was removed wait for ever', async () => {
    const { app } = await start();
    let fail = (_: Error) => {};
    app.fake.before = (call) => (call.startsWith('putObject') ? new Promise<void>((_, reject) => (fail = reject)) : undefined);
    const save = app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'Cinema') }]);
    await moment();
    await app.state().removeAccount(USER);
    fail(new app.BackendError('network', 'No connection'));
    await save.catch(() => {});
    await moment();
    expect(app.entries()).toEqual([]);
    expect(await app.storage.loadQueue()).toEqual([]);
  });

  it('goes with a change the user discards while it is on its way', async () => {
    const { app, url } = await start();
    app.fake.before = () => {
      throw new app.BackendError('network', 'No connection');
    };
    await app.state().applyOps([{ type: 'update', url, etag: etagOf(app, url), data: ics('a', 'Not after all') }]);
    app.fake.before = undefined;
    const hung = hang(app, 'putObject', 'before');
    void app.sync().catch(() => {});
    await hung;
    void app.state().discardChange(app.entries()[0].id);
    const next = await restart(app);
    await settled(next);
    expect(next.onServer()).toEqual(['Dentist']);
  });
});

describe('a second copy of the app, in a browser that cannot keep it from running', () => {
  it('that removed an account while the first one was sending: a delete undone meanwhile stays undone, with nothing to ask', async () => {
    const { app, url } = await start();
    (await import('@/lib/tabs')).onOutdated(() => {});
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await app.state().applyOps([{ type: 'delete', url, etag: etagOf(app, url) }]);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    let answer = () => {};
    app.fake.after = (call) => (call.startsWith('deleteObject') ? new Promise<void>((resolve) => (answer = resolve)) : undefined);
    void app.sync().catch(() => {});
    await vi.waitFor(() => expect(app.onServer()).toEqual([]));
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'Dentist') }]);
    await moment();
    // From now on this copy stores nothing, and it loads again (lib/tabs.ts) before it sends anything else.
    localStorage.setItem('calendar.accountGen', 'changed by the other one');
    app.fake.before = (call) => (call.startsWith('putObject') ? new Promise<void>(() => {}) : undefined);
    answer();
    const next = await restart(app);
    await settled(next);
    expect(next.onServer()).toEqual(['Dentist']);
  });

  it('leaves a change alone that the first one is still sending', async () => {
    const { app } = await start();
    let answer = () => {};
    app.fake.before = (call) => (call.startsWith('putObject') ? new Promise<void>((resolve) => (answer = resolve)) : undefined);
    const save = app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'Cinema') }]);
    await moment();
    const second = await boot(app.fake, { alone: false });
    expect(second.entries()).toEqual([]);
    await second.sync();
    expect(app.fake.calls.filter((call) => call.startsWith('putObject'))).toHaveLength(1);
    expect(await notes(second)).toEqual(['create']);
    answer();
    await save;
    await moment();
    expect(app.onServer()).toEqual(['Cinema', 'Dentist']);
    expect(await notes(second)).toEqual([]);
  });

  it('takes it over once no send can take that long', async () => {
    const { app } = await start();
    const hung = hang(app, 'putObject', 'before');
    void app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'n', data: ics('n', 'Cinema') }]);
    await hung;
    await moment();
    app.stop();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const second = await boot(app.fake, { alone: false });
    expect(second.titles()).toEqual(['Dentist']);
    const [later, ms] = timers.mock.calls.find(([, after]) => (after ?? 0) > 60_000)!;
    timers.mockRestore();
    expect(ms).toBeLessThanOrEqual(120_000);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + ms!);
    (later as () => void)();
    await vi.waitFor(() => expect(second.onServer()).toEqual(['Cinema', 'Dentist']));
    await second.sync();
    expect(second.titles()).toEqual(['Cinema', 'Dentist']);
    expect(second.entries()).toEqual([]);
  });
});

describe('a move between the device and a server, the app stopped on the way', () => {
  it.each(['before', 'after'] as const)('to the server, stopped %s it had the copy', async (when) => {
    const { app } = await start();
    await app.state().setupLocalDefaults();
    const local = app.state().calendars.find((c) => c.accountId === 'local' && c.components.includes('VEVENT'))!;
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: local.id, uid: 'l', data: ics('l', 'Here') }]);
    const hung = hang(app, 'putObject', when);
    void app.state().moveObject(url, app.cal('home').id, ics('l', 'Here'), 'l');
    await hung;
    const next = await restart(app);
    const here = (a: App) => Object.values(a.state().objects[local.id] ?? {}).map((o) => title(o.data));
    expect([here(next), next.titles('home')]).toEqual([[], ['Here']]);
    await settled(next);
    expect(next.onServer('home')).toEqual(['Here']);
    expect(await next.storage.loadObjects(local.id)).toEqual([]);
  });

  it.each(['before', 'after'] as const)('to the device, stopped %s the server deleted the original', async (when) => {
    const { app, url } = await start();
    await app.state().setupLocalDefaults();
    const local = app.state().calendars.find((c) => c.accountId === 'local' && c.components.includes('VEVENT'))!;
    const hung = hang(app, 'deleteObject', when);
    void app.state().moveObject(url, local.id, ics('a', 'Dentist'), 'a');
    await hung;
    const next = await restart(app);
    await settled(next);
    expect(next.onServer()).toEqual([]);
    expect(Object.values(next.state().objects[local.id]).map((o) => title(o.data))).toEqual(['Dentist']);
  });
});
