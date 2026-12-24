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

describe('the outbox', () => {
  it('tells the "kept for later" listeners when the server was out of reach, not when a change only waits behind one that is on its way', async () => {
    const app = await ready();
    await app.sync();
    const told: string[] = [];
    app.onQueued((e) => told.push(e.url));
    app.offline();
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'A') }]);
    await vi.waitFor(() => expect(told).toHaveLength(1));
    // The connection is back; a second change queues behind the first, which is sent in a moment: no notice.
    app.online();
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'b', data: ics('b', 'B') }]);
    await vi.waitFor(async () => expect((await app.storage.loadQueue<{ url: string }>())?.some((e) => e.url.includes('/b.'))).toBe(false));
    expect(told).toHaveLength(1);
  });

  it('keeps a change made without a connection, on screen and on disk, and sends it with the next sync', async () => {
    const app = await ready();
    await app.sync();
    app.offline();
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'dentist', data: ics('dentist', 'Dentist') }]);
    expect(app.titles()).toEqual(['Dentist']);
    expect(app.entries()).toMatchObject([{ url, kind: 'create', state: 'pending', etag: '' }]);
    await vi.waitFor(async () => expect((await app.storage.loadObjects(app.cal().id))?.map((o) => o.url)).toEqual([url]));
    await vi.waitFor(async () => expect(await app.storage.loadQueue()).toHaveLength(1));

    await expect(app.sync()).rejects.toMatchObject({ code: 'network' });
    expect(app.titles()).toEqual(['Dentist']);

    app.online();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual(['Dentist']);
    expect(app.state().objects[app.cal().id][url].etag).not.toBe('');
  });

  it("doesn't even try while the browser knows it is offline", async () => {
    const app = await ready();
    await app.sync();
    vi.stubGlobal('navigator', { ...navigator, onLine: false });
    app.fake.calls.length = 0;
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a') }]);
    expect(app.fake.calls.filter((c) => c.startsWith('putObject'))).toEqual([]);
    expect(app.entries()).toHaveLength(1);
  });

  it('sends changes in the order they were made', async () => {
    const app = await ready();
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'one', data: ics('one', 'One') }]);
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'two', data: ics('two', 'Two') }]);
    expect(app.entries().map((e) => title(e.data))).toEqual(['One', 'Two']);
    // The tries those saves set off end first (offline, they fail).
    await app.sync().catch(() => {});
    app.online();
    app.fake.calls.length = 0;
    await app.sync();
    expect(app.fake.calls.filter((c) => c.startsWith('putObject')).map((c) => c.split('/').pop())).toEqual(['one.ics', 'two.ics']);
  });

  it('queues a change behind one that waits, even with a connection', async () => {
    const app = await ready();
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'one', data: ics('one', 'One') }]);
    // Reachable again; One has not gone yet. Two must not overtake it.
    const held: string[] = [];
    app.fake.before = (call) => {
      held.push(call);
      throw new app.BackendError('network', 'Still out');
    };
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'two', data: ics('two', 'Two') }]);
    expect(app.entries().map((e) => title(e.data))).toEqual(['One', 'Two']);
    // The send it set off tried One first.
    await vi.waitFor(() => expect(held[0]).toMatch(/^putObject create .*one\.ics/));
  });

  it('a delete right after a save (undo) waits for the save on its way, then goes, never marked out of reach (emulator V3P D1)', async () => {
    const app = await ready();
    await app.sync();
    let let_go!: () => void;
    const held = new Promise<void>((r) => (let_go = r));
    app.fake.before = (call) => (call.startsWith('putObject') ? held : undefined);
    const creating = app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'quick', data: ics('quick', 'Quick') }]);
    await vi.waitFor(() => expect(app.titles()).toEqual(['Quick']));
    const url = Object.keys(app.state().objects[app.cal().id])[0];
    // Undo while the create is still on its way.
    await app.state().applyOps([{ type: 'delete', url, etag: '' }]);
    expect(app.entries()).toMatchObject([{ kind: 'delete', state: 'pending' }]);
    expect(app.entries()[0].stalled).toBeFalsy();
    app.fake.before = undefined;
    let_go();
    await creating;
    await vi.waitFor(() => expect(app.entries()).toEqual([]), { timeout: 15000 });
    expect(app.onServer()).toEqual([]);
    expect(app.titles()).toEqual([]);
  });

  it('folds several edits of one item into one change, and a create never tried and deleted again into none', async () => {
    const app = await ready();
    await app.sync();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    app.offline();
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'First') }]);
    await app.state().applyOps([{ type: 'update', url, etag: '', data: ics('a', 'Second') }]);
    expect(app.entries()).toMatchObject([{ kind: 'create' }]);
    expect(title(app.entries()[0].data)).toBe('Second');
    await app.state().applyOps([{ type: 'delete', url, etag: '' }]);
    expect(app.entries()).toEqual([]);
    expect(app.titles()).toEqual([]);
  });

  it('a create sent without an answer, then deleted, does not come back when it had arrived', async () => {
    const app = await ready();
    await app.sync();
    app.fake.after = (call) => {
      if (call.startsWith('putObject')) throw new app.BackendError('network', 'The answer is lost');
    };
    const [url] = await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'First') }]);
    expect(app.onServer()).toEqual(['First']);
    app.fake.after = undefined;
    app.offline();
    await app.state().applyOps([{ type: 'delete', url, etag: '' }]);
    await app.sync().catch(() => {});
    app.online();
    await app.sync();
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.titles()).toEqual([]);
    expect(app.onServer()).toEqual([]);
  });

  it('a change made while a sent one is written off the list builds on what was sent', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Original'));
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'update', url, etag: app.state().objects[app.cal().id][url].etag, data: ics('a', 'First') }]);
    app.online();
    // As soon as the entry goes, before that is on disk, the item is changed again.
    let again: Promise<unknown> | undefined;
    const stop = app.useOutbox.subscribe((s) => {
      if (s.entries.length || again) return;
      again = app.state().applyOps([{ type: 'update', url, etag: app.state().objects[app.cal().id][url].etag, data: ics('a', 'Second') }]);
    });
    await app.sync();
    stop();
    await again;
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.titles()).toEqual(['Second']);
    expect(app.onServer()).toEqual(['Second']);
  });

  it('keeps an item it is waiting to send as it is here, whatever a sync brings meanwhile', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Original'));
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'update', url, etag: app.state().objects[app.cal().id][url].etag, data: ics('a', 'Mine') }]);
    // Another device changes it; this device's send keeps failing, the reading works.
    app.fake.seed('work', 'a', ics('a', 'Theirs'));
    app.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new app.BackendError('network', 'Flaky');
    };
    await expect(app.sync()).rejects.toMatchObject({ code: 'network' });
    expect(app.titles()).toEqual(['Mine']);
  });

  it('survives a restart', async () => {
    const first = await ready();
    await first.sync();
    first.offline();
    await first.state().applyOps([{ type: 'create', calendarId: first.cal().id, uid: 'a', data: ics('a', 'Before restart') }]);
    await vi.waitFor(async () => expect(await first.storage.loadQueue()).toHaveLength(1));

    first.online();
    const again = await boot(first.fake);
    expect(again.titles()).toEqual(['Before restart']);
    expect(again.entries()).toHaveLength(1);
    await again.sync();
    expect(again.entries()).toEqual([]);
    expect(again.onServer()).toEqual(['Before restart']);
  });

  it('keeps the changes on disk it could not read at start, and sends them with the new ones (audit BUG-6)', async () => {
    const first = await ready();
    await first.sync();
    first.offline();
    await first.state().applyOps([{ type: 'create', calendarId: first.cal().id, uid: 'a', data: ics('a', 'Before restart') }]);
    await vi.waitFor(async () => expect(await first.storage.loadQueue()).toHaveLength(1));

    // The next start cannot read the list (Safari losing its IndexedDB connection, say).
    let failOnce = true;
    vi.doMock('@/lib/storage', async (importOriginal) => {
      const real = await importOriginal<typeof import('@/lib/storage')>();
      return {
        ...real,
        loadQueue: async <T,>() => {
          if (failOnce) {
            failOnce = false;
            return null;
          }
          return real.loadQueue<T>();
        },
      };
    });
    const again = await boot(first.fake);
    vi.doUnmock('@/lib/storage');
    expect(failOnce).toBe(false);
    expect(again.entries()).toEqual([]);
    again.offline();
    await again.state().applyOps([{ type: 'create', calendarId: again.cal().id, uid: 'b', data: ics('b', 'After restart') }]);
    await vi.waitFor(async () => expect(((await again.storage.loadQueue()) as { data?: string }[] | null)?.map((e) => title(e.data)).sort()).toEqual(['After restart', 'Before restart']));
    expect(again.entries().map((e) => title(e.data))).toEqual(['Before restart', 'After restart']);

    again.online();
    await again.sync();
    expect(again.entries()).toEqual([]);
    expect(again.onServer()).toEqual(['After restart', 'Before restart']);
  });

  it('settles silently when an earlier send arrived and only its answer was lost', async () => {
    const app = await ready();
    await app.sync();
    let lose = true;
    app.fake.after = () => {
      if (lose) throw new app.BackendError('network', 'Answer lost');
    };
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'Once') }]);
    lose = false;
    app.fake.after = undefined;
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual(['Once']);
  });

  it('drops a delete of something already deleted on the server', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Gone'));
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'delete', url, etag: app.state().objects[app.cal().id][url].etag }]);
    app.online();
    app.fake.remove('work', url);
    await app.sync();
    expect(app.entries()).toEqual([]);
    expect(app.titles()).toEqual([]);
  });
});

describe('conflicts', () => {
  /** "Dentist" moved here while offline; meanwhile its address changed on another device. */
  async function conflicted() {
    const app = await ready();
    const url = app.fake.seed('work', 'dentist', ics('dentist', 'Dentist'));
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'update', url, etag: app.state().objects[app.cal().id][url].etag, data: ics('dentist', 'Dentist at 3') }]);
    app.fake.seed('work', 'dentist', ics('dentist', 'Dentist new address'));
    app.online();
    await app.sync();
    return { ...app, url };
  }

  it('never overwrites a newer version: the change waits for a choice', async () => {
    const app = await conflicted();
    expect(app.entries()).toMatchObject([{ state: 'conflict', kind: 'update' }]);
    expect(title(app.entries()[0].server?.data)).toBe('Dentist new address');
    expect(app.onServer()).toEqual(['Dentist new address']);
    expect(app.titles()).toEqual(['Dentist at 3']);
    // Further syncs leave it alone and don't hold up the rest.
    app.fake.seed('work', 'other', ics('other', 'Other'));
    await app.sync();
    expect(app.titles()).toEqual(['Dentist at 3', 'Other']);
  });

  it('keep mine: sends this version over the server\'s', async () => {
    const app = await conflicted();
    await app.state().resolveConflict(app.entries()[0].id, 'mine');
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual(['Dentist at 3']);
  });

  it('keep mine goes out at once, even while a sync is running (found by hand: it waited for the next round)', async () => {
    const app = await conflicted();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let hold = true;
    app.fake.before = async (call) => {
      if (hold && call === 'listCalendars') {
        hold = false;
        await held;
      }
    };
    const running = app.sync();
    await vi.waitFor(() => expect(hold).toBe(false));
    const choosing = app.state().resolveConflict(app.entries()[0].id, 'mine');
    release();
    await running;
    await choosing;
    expect(app.entries()).toEqual([]);
    expect(app.onServer()).toEqual(['Dentist at 3']);
  });

  it('keep the other: shows the server\'s version and forgets this one', async () => {
    const app = await conflicted();
    await app.state().resolveConflict(app.entries()[0].id, 'theirs');
    expect(app.entries()).toEqual([]);
    expect(app.titles()).toEqual(['Dentist new address']);
    expect(app.onServer()).toEqual(['Dentist new address']);
  });

  it('keep both: the server\'s stays, this one becomes an item of its own', async () => {
    const app = await conflicted();
    await app.state().resolveConflict(app.entries()[0].id, 'both');
    await vi.waitFor(() => expect(app.onServer()).toEqual(['Dentist at 3', 'Dentist new address']));
    expect(app.titles()).toEqual(['Dentist at 3', 'Dentist new address']);
    const uids = [...app.fake.calendars.get('work')!.objects.values()].map((o) => /^UID:(.*)$/m.exec(o.data)?.[1]);
    expect(new Set(uids).size).toBe(2);
    expect(app.entries()).toEqual([]);
  });

  it('keep both: when the server refuses the copy, this version stays as the conflict it was', async () => {
    const app = await conflicted();
    app.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new app.BackendError('forbidden', 'Read-only now');
    };
    await expect(app.state().resolveConflict(app.entries()[0].id, 'both')).rejects.toThrow('Read-only now');
    expect(app.entries()).toMatchObject([{ state: 'conflict', kind: 'update' }]);
    expect(title(app.entries()[0].data)).toBe('Dentist at 3');
    expect(app.titles()).toEqual(['Dentist at 3']);
  });

  it('keep the other after the server changed again shows the newest server version (audit BUG-5)', async () => {
    const app = await conflicted();
    // Changed once more on another device before the user picks; a regular sync runs meanwhile.
    app.fake.seed('work', 'dentist', ics('dentist', 'Dentist v3'));
    await app.sync();
    expect(title(app.entries()[0].server?.data)).toBe('Dentist v3');
    await app.state().resolveConflict(app.entries()[0].id, 'theirs');
    await app.sync();
    expect(app.titles()).toEqual(['Dentist v3']);
    expect(app.onServer()).toEqual(['Dentist v3']);
  });

  it('keep the other fetches the server copy at the moment of the choice', async () => {
    const app = await conflicted();
    // Changed elsewhere with no sync in between.
    app.fake.seed('work', 'dentist', ics('dentist', 'Dentist v4'));
    await app.state().resolveConflict(app.entries()[0].id, 'theirs');
    expect(app.titles()).toEqual(['Dentist v4']);
  });

  it('discarding a conflict shows the server copy as it is now, or the kept one when out of reach', async () => {
    const app = await conflicted();
    app.fake.seed('work', 'dentist', ics('dentist', 'Dentist v5'));
    app.offline();
    await app.state().discardChange(app.entries()[0].id);
    expect(app.entries()).toEqual([]);
    expect(app.titles()).toEqual(['Dentist new address']);
    app.online();
    await app.state().syncAccount(USER, { full: true });
    expect(app.titles()).toEqual(['Dentist v5']);
  });

  it('a conflict whose item is deleted on the server meanwhile: keep the other removes it here', async () => {
    const app = await conflicted();
    app.fake.remove('work', app.url);
    await app.sync();
    expect(app.entries()).toMatchObject([{ state: 'conflict', server: null }]);
    await app.state().resolveConflict(app.entries()[0].id, 'theirs');
    expect(app.titles()).toEqual([]);
  });

  it('a change of something deleted elsewhere: keep mine puts it back', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Kept'));
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'update', url, etag: app.state().objects[app.cal().id][url].etag, data: ics('a', 'Edited') }]);
    app.fake.remove('work', url);
    app.online();
    await app.sync();
    expect(app.entries()).toMatchObject([{ state: 'conflict', server: null }]);
    await app.state().resolveConflict(app.entries()[0].id, 'mine');
    expect(app.onServer()).toEqual(['Edited']);
  });
});

describe('refused changes', () => {
  it('are marked failed, and can be tried again or discarded', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Server copy'));
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'update', url, etag: app.state().objects[app.cal().id][url].etag, data: ics('a', 'Refused edit') }]);
    app.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new app.BackendError('forbidden', 'Read-only now');
    };
    await app.sync();
    expect(app.entries()).toMatchObject([{ state: 'failed', error: 'Read-only now' }]);

    await app.state().retryChange(app.entries()[0].id);
    expect(app.entries()).toMatchObject([{ state: 'failed' }]);

    app.online();
    await app.state().discardChange(app.entries()[0].id);
    expect(app.entries()).toEqual([]);
    expect(app.titles()).toEqual(['Server copy']);
  });

  it('an edit of a refused change is sent again with the next sync, not left failed', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'Server copy'));
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'update', url, etag: app.state().objects[app.cal().id][url].etag, data: ics('a', 'Refused edit') }]);
    app.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new app.BackendError('forbidden', 'Read-only now');
    };
    await app.sync();
    expect(app.entries()).toMatchObject([{ state: 'failed' }]);
    // Writable again; the user edits the same item once more.
    app.fake.before = undefined;
    app.fake.before = () => {
      throw new app.BackendError('network', 'No connection');
    };
    await app.state().applyOps([{ type: 'update', url, etag: '', data: ics('a', 'Second try') }]);
    await vi.waitFor(() => expect(app.entries()).toMatchObject([{ state: 'pending', error: undefined }]));
    expect(title(app.entries()[0].data)).toBe('Second try');
    app.online();
    await vi.waitFor(async () => {
      await app.sync().catch(() => {});
      expect(app.entries()).toEqual([]);
    });
    expect(app.onServer()).toEqual(['Second try']);
  });

  it('one refused as too large does not hold up the sync of the account (audit BUG-9)', async () => {
    const app = await ready();
    await app.sync();
    app.offline();
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'big', data: ics('big', 'Huge attachment') }]);
    // Reachable again, but the relay refuses that item as too large (an HTTP error since BUG-9).
    app.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new app.BackendError('other', 'The item is too large to send', { status: 413 });
    };
    app.fake.seed('work', 'other', ics('other', 'From another device'));
    await app.sync();
    expect(app.entries()).toMatchObject([{ state: 'failed' }]);
    expect(app.titles()).toEqual(['From another device', 'Huge attachment']);
  });

  it('are still taken back at once when the server is reachable', async () => {
    const app = await ready();
    await app.sync();
    app.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new app.BackendError('forbidden', 'No');
    };
    await expect(app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a') }])).rejects.toThrow('No');
    expect(app.titles()).toEqual([]);
    expect(app.entries()).toEqual([]);
  });
});

describe('withNewUid', () => {
  it('gives the item a new UID, also when the line was folded', async () => {
    const { withNewUid } = await boot();
    const folded = 'BEGIN:VEVENT\r\nUID:a-very-long-uid-that-the-writer-\r\n folded-onto-two-lines\r\nSUMMARY:X\r\nEND:VEVENT';
    expect(withNewUid(folded, 'new-uid')).toBe('BEGIN:VEVENT\r\nUID:new-uid\r\nSUMMARY:X\r\nEND:VEVENT');
  });
});
