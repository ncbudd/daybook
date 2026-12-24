// @vitest-environment jsdom
// Daybook: an item moved to another calendar while another device changed it. It ends up in one calendar, with that
// change, or the user is asked; it is never in both, and never gone.
import { IDBFactory } from 'fake-indexeddb';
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

/** An event in "home" that this device moves to "work", by default without a connection. */
async function start(options: { uniqueUids?: boolean; data?: string } = {}) {
  const app = await boot();
  Object.assign((app.fake as unknown as { options: object }).options, { uniqueUids: options.uniqueUids });
  app.fake.addCalendar('home', { components: ['VEVENT', 'VTODO'] });
  app.fake.addCalendar('work', { components: ['VEVENT', 'VTODO'] });
  app.fake.addCalendar('club', { components: ['VEVENT', 'VTODO'] });
  const url = app.fake.seed('home', 'a', options.data ?? ics('a', 'Dentist'));
  await app.sync();
  await moment();
  return { app, url };
}

const COPY = 'fake://work/a.ics';

function offline(app: App) {
  app.fake.before = () => {
    throw new app.BackendError('network', 'No connection');
  };
}

const online = (app: App) => void (app.fake.before = undefined);

/** Moved to "work" without a connection as `data`, and renamed in "home" by another device. */
async function movedAndRenamed(app: App, url: string, data = ics('a', 'Dentist'), theirs = ics('a', 'Dentist at noon')) {
  offline(app);
  await app.state().moveObject(url, app.cal('work').id, data, 'a');
  await app.sync().catch(() => {});
  app.fake.seed('home', 'a', theirs);
  online(app);
}

async function synced(app: App) {
  for (let i = 0; i < 3; i++) {
    await app.sync().catch(() => {});
    await moment();
  }
}

/** Where the item is, for this device and on the server: the same, and nothing is asked. */
async function endsAs(app: App, where: { home?: string[]; work?: string[]; club?: string[] }) {
  await synced(app);
  expect(app.entries()).toEqual([]);
  for (const id of ['home', 'work', 'club'] as const) {
    expect([id, app.onServer(id)]).toEqual([id, where[id] ?? []]);
    expect([id, app.titles(id)]).toEqual([id, where[id] ?? []]);
  }
}

/** The one question asked. */
async function asked(app: App) {
  await synced(app);
  const questions = app.entries().filter((e) => e.state !== 'pending');
  expect(questions).toMatchObject([{ kind: 'delete', state: 'conflict' }]);
  return questions[0];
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

describe.each([false, true])('an item moved here and renamed on another device (one UID per account: %s)', (uniqueUids) => {
  it('moved without a connection: it is moved, with its new name, and nothing is asked', async () => {
    const { app, url } = await start({ uniqueUids });
    await movedAndRenamed(app, url);
    await endsAs(app, { work: ['Dentist at noon'] });
  });

  it('moved with a connection, the new name not known here yet: the same', async () => {
    const { app, url } = await start({ uniqueUids });
    app.fake.seed('home', 'a', ics('a', 'Dentist at noon'));
    await app.state().moveObject(url, app.cal('work').id, ics('a', 'Dentist'), 'a');
    await endsAs(app, { work: ['Dentist at noon'] });
  });

  it.each([
    ['putObject update', 'before'],
    ['putObject update', 'after'],
    ['deleteObject', 'before'],
    ['deleteObject', 'after'],
  ] as const)('the app stopped at %s, %s the server did it', async (call, when) => {
    const { app, url } = await start({ uniqueUids });
    await movedAndRenamed(app, url);
    // The first delete is the one refused. Not every server is sent the update: it may take the new name with the copy.
    let deletes = 0;
    const hung = new Promise<void>((resolve) => {
      app.fake[when] = (made) => {
        if (!made.startsWith(call) || (call === 'deleteObject' && when === 'before' && ++deletes < 2)) return undefined;
        resolve();
        return new Promise<void>(() => {});
      };
    });
    const run = app.sync().catch(() => {});
    await Promise.race([hung, run]);
    const next = await restart(app);
    await endsAs(next, { work: ['Dentist at noon'] });
  });

  it('renamed here too, with the move: asked, and the other one kept: it is where it was, once', async () => {
    const { app, url } = await start({ uniqueUids });
    await movedAndRenamed(app, url, ics('a', 'Dentist with forms'));
    const question = await asked(app);
    expect(question.moved).toMatchObject({ calendarId: app.cal('work').id });
    await app.state().resolveConflict(question.id, 'theirs');
    await endsAs(app, { home: ['Dentist at noon'] });
  });

  it('renamed here too, with the move: asked, and this one kept: it is where it was moved to, once', async () => {
    const { app, url } = await start({ uniqueUids });
    await movedAndRenamed(app, url, ics('a', 'Dentist with forms'));
    await app.state().resolveConflict((await asked(app)).id, 'mine');
    await endsAs(app, { work: ['Dentist with forms'] });
  });

  it('a repeating one with a date of its own is asked about', async () => {
    const single = ics('a', 'Dentist');
    const event = /BEGIN:VEVENT[\s\S]*END:VEVENT\r?\n/.exec(single)![0];
    const withDate = (name: string) =>
      ics('a', name).replace('END:VEVENT', 'RRULE:FREQ=DAILY;COUNT=5\r\nEND:VEVENT').replace('END:VCALENDAR', `${event.replace(/^SUMMARY:.*$/m, 'SUMMARY:Another day').replace('END:VEVENT', 'RECURRENCE-ID;TZID=America/New_York:20261113T090000\r\nEND:VEVENT')}END:VCALENDAR`);
    const { app, url } = await start({ uniqueUids, data: withDate('Dentist') });
    await movedAndRenamed(app, url, withDate('Dentist'), withDate('Dentist at noon'));
    await app.state().resolveConflict((await asked(app)).id, 'theirs');
    await synced(app);
    expect(app.entries()).toEqual([]);
    expect([app.fake.urls('home'), app.fake.urls('work')]).toEqual([[url], []]);
  });

  it('moved on to a third calendar before any of it was sent', async () => {
    const { app, url } = await start({ uniqueUids });
    offline(app);
    await app.state().moveObject(url, app.cal('work').id, ics('a', 'Dentist'), 'a');
    await app.state().moveObject(COPY, app.cal('club').id, ics('a', 'Dentist'), 'a');
    app.fake.seed('home', 'a', ics('a', 'Dentist at noon'));
    online(app);
    await endsAs(app, { club: ['Dentist at noon'] });
  });

  it('moved and then deleted here: asked as a deleted one', async () => {
    const { app, url } = await start({ uniqueUids });
    offline(app);
    await app.state().moveObject(url, app.cal('work').id, ics('a', 'Dentist'), 'a');
    await app.state().applyOps([{ type: 'delete', url: COPY, etag: '' }]);
    app.fake.seed('home', 'a', ics('a', 'Dentist at noon'));
    online(app);
    const question = await asked(app);
    expect(question.moved).toBeUndefined();
    await app.state().resolveConflict(question.id, 'theirs');
    await endsAs(app, { home: ['Dentist at noon'] });
  });
});

describe('an item moved here and changed on another device', () => {
  /** The question asked because the move brought a new name of its own. */
  async function question() {
    const { app, url } = await start();
    await movedAndRenamed(app, url, ics('a', 'Dentist with forms'));
    return { app, url, entry: await asked(app) };
  }
  const copyOf = (app: App) => app.state().objects[app.cal('work').id][COPY];

  it('the copy changed here before the choice: keeping the other deletes nothing', async () => {
    const { app, entry } = await question();
    await app.state().applyOps([{ type: 'update', url: COPY, etag: copyOf(app).etag, data: ics('a', 'Dentist with X-rays') }]);
    await synced(app);
    await app.state().resolveConflict(entry.id, 'theirs');
    await endsAs(app, { home: ['Dentist at noon'], work: ['Dentist with X-rays'] });
  });

  it('the copy changed on another device before the choice, not known here yet: the same', async () => {
    const { app, entry } = await question();
    app.fake.seed('work', 'a', ics('a', 'Dentist with X-rays'));
    await app.state().resolveConflict(entry.id, 'theirs');
    await endsAs(app, { home: ['Dentist at noon'], work: ['Dentist with X-rays'] });
  });

  it('the copy changed there while this one was still offline: asked, and nothing of it is overwritten', async () => {
    const { app, url } = await start();
    offline(app);
    await app.state().moveObject(url, app.cal('work').id, ics('a', 'Dentist'), 'a');
    app.fake.seed('home', 'a', ics('a', 'Dentist at noon'));
    online(app);
    app.fake.after = (call) => {
      if (call.startsWith('putObject create')) app.fake.seed('work', 'a', ics('a', 'Dentist with X-rays'));
      return undefined;
    };
    await asked(app);
    expect([app.onServer('home'), app.onServer('work')]).toEqual([['Dentist at noon'], ['Dentist with X-rays']]);
  });

  it.each(['theirs', 'mine'] as const)('the original gone by the time of the choice (%s): the copy is the only one left, and stays', async (choice) => {
    const { app, url, entry } = await question();
    app.fake.remove('home', url);
    await app.state().resolveConflict(entry.id, choice);
    await endsAs(app, { work: ['Dentist with forms'] });
  });

  it('no connection at the time of the choice: nothing happens, and it is asked again', async () => {
    const { app, entry } = await question();
    offline(app);
    await expect(app.state().resolveConflict(entry.id, 'theirs')).rejects.toMatchObject({ code: 'network' });
    online(app);
    expect((await asked(app)).id).toBe(entry.id);
    expect([app.onServer('home'), app.onServer('work')]).toEqual([['Dentist at noon'], ['Dentist with forms']]);
    await app.state().resolveConflict(entry.id, 'theirs');
    await endsAs(app, { home: ['Dentist at noon'] });
  });

  it('the app stopped while the copy is taken away after the choice: that is done at the next start', async () => {
    const { app, entry } = await question();
    const hung = hang(app, 'deleteObject', 'before');
    void app.state().resolveConflict(entry.id, 'theirs');
    await hung;
    const next = await restart(app);
    await endsAs(next, { home: ['Dentist at noon'] });
  });

  it('the copy cannot take the new name (refused): the original is not deleted, and it is asked', async () => {
    const { app, url } = await start();
    await movedAndRenamed(app, url);
    app.fake.before = (call) => {
      if (call.startsWith('putObject update')) throw new app.BackendError('forbidden', 'Not allowed', { status: 403 });
      return undefined;
    };
    await asked(app);
    expect([app.onServer('home'), app.onServer('work')]).toEqual([['Dentist at noon'], ['Dentist']]);
  });

  it('with guests, whom the change would write to: asked', async () => {
    const withGuest = (name: string) => ics('a', name).replace('END:VEVENT', 'ORGANIZER:mailto:sam@example.org\r\nATTENDEE:mailto:alex@example.org\r\nEND:VEVENT');
    const { app, url } = await start({ data: withGuest('Dentist') });
    await movedAndRenamed(app, url, withGuest('Dentist'), withGuest('Dentist at noon'));
    await asked(app);
    expect([app.onServer('home'), app.onServer('work')]).toEqual([['Dentist at noon'], ['Dentist']]);
  });

  it('moved to a calendar on the device: asked, and the other one kept, the copy goes', async () => {
    const { app, url } = await start();
    const here = await app.state().createCalendar('local', { name: 'Here', color: '#336699', components: ['VEVENT'] });
    offline(app);
    await app.state().moveObject(url, here.id, ics('a', 'Dentist'), 'a');
    app.fake.seed('home', 'a', ics('a', 'Dentist at noon'));
    online(app);
    await app.state().resolveConflict((await asked(app)).id, 'theirs');
    await endsAs(app, { home: ['Dentist at noon'] });
    expect(Object.keys(app.state().objects[here.id] ?? {})).toEqual([]);
  });

  it('a server that is busy just then: done with a later sync, the original not deleted before', async () => {
    const { app, url } = await start();
    await movedAndRenamed(app, url);
    app.fake.before = (call) => {
      if (call.startsWith('putObject update')) throw new app.BackendError('other', 'Busy', { status: 503 });
      return undefined;
    };
    // And it holds up nothing else.
    await app.sync();
    expect(app.entries()).toMatchObject([{ kind: 'delete', state: 'pending' }]);
    expect([app.onServer('home'), app.onServer('work')]).toEqual([['Dentist at noon'], ['Dentist']]);
    online(app);
    await endsAs(app, { work: ['Dentist at noon'] });
  });

  it('changed there once more in between: asked, with what is there now', async () => {
    const { app, url } = await start();
    await movedAndRenamed(app, url);
    app.fake.after = (call) => {
      if (call.startsWith('putObject update')) app.fake.seed('home', 'a', ics('a', 'Dentist at one'));
      return undefined;
    };
    const entry = await asked(app);
    expect(title(entry.server!.data)).toBe('Dentist at one');
    await app.state().resolveConflict(entry.id, 'theirs');
    await endsAs(app, { home: ['Dentist at one'] });
  });

  it('the copy changed here while it takes the new name: neither is lost', async () => {
    const { app, url } = await start();
    await movedAndRenamed(app, url);
    let edited: Promise<unknown> | undefined;
    app.fake.before = (call) => {
      if (call.startsWith('putObject update') && !edited) edited = app.state().applyOps([{ type: 'update', url: COPY, etag: copyOf(app).etag, data: ics('a', 'Dentist with X-rays') }]);
      return undefined;
    };
    await synced(app);
    await edited;
    expect([app.onServer('home'), app.onServer('work')]).toEqual([[], ['Dentist at noon']]);
    expect(app.entries()).toMatchObject([{ kind: 'update', url: COPY, state: 'conflict' }]);
    expect(app.titles('work')).toEqual(['Dentist with X-rays']);
  });
});

describe.each(['before', 'after'] as const)('an item moved back while it was still being moved, the app stopped %s the server deleted the original', (when) => {
  it.each([false, true])('is back, and nothing is asked (one UID per account: %s)', async (uniqueUids) => {
    const { app, url } = await start({ uniqueUids });
    offline(app);
    await app.state().moveObject(url, app.cal('work').id, ics('a', 'Dentist'), 'a');
    // The sync begun with the move is still failing.
    await app.sync().catch(() => {});
    online(app);
    const hung = hang(app, 'deleteObject fake://home', when);
    void app.sync().catch(() => {});
    await hung;
    void app.state().moveObject(COPY, app.cal('home').id, ics('a', 'Dentist'), 'a').catch(() => {});
    const next = await restart(app);
    await endsAs(next, { home: ['Dentist'] });
  });
});
