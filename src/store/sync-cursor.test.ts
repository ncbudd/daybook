// @vitest-environment jsdom
// Daybook: servers whose cursor (ctag, sync token) is a fingerprint of what a calendar holds, like Radicale. When another
// device undoes what was written here, the calendar is back at the cursor known here, and the server has nothing to tell.
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeBackend } from '@/lib/backend/fake';
import type { ObjectChanges } from '@/lib/backend/types';
import { createEventIcs } from '@/lib/ical/events';

vi.setConfig({ testTimeout: 30_000 });

const USER = 'user1';
const SERVER = { id: USER, kind: 'caldav' as const, name: 'Server', serverUrl: 'https://dav.example.org/', username: 'me', password: 'secret', useProxy: false };

const ics = (uid: string, title: string) =>
  createEventIcs({ uid, title, description: '', location: '', start: new Date(2026, 10, 12, 9, 0), end: new Date(2026, 10, 12, 10, 0), allDay: false, timezone: 'America/New_York', alarms: [], busy: true, attendees: [], categories: [] });
const title = (data: string) => /^SUMMARY:(.*)$/m.exec(data)?.[1].trim();

type Cursor = 'ctag and sync token' | 'ctag' | 'sync token';

class Fingerprints extends FakeBackend {
  private states = new Map<string, Map<string, string>>();

  constructor(private readonly cursor: Cursor) {
    super();
  }

  private fingerprint(remoteId: string): string {
    const now = new Map([...this.calendars.get(remoteId)!.objects].map(([url, o]) => [url, title(o.data)!]));
    const key = JSON.stringify([...now].sort());
    this.states.set(key, now);
    return key;
  }

  async listCalendars() {
    return (await super.listCalendars()).map((c) => ({
      ...c,
      ctag: this.cursor === 'sync token' ? undefined : this.fingerprint(c.remoteId),
      syncToken: this.cursor === 'ctag' ? undefined : this.fingerprint(c.remoteId),
    }));
  }

  /** What differs between then and now, and no more than that. */
  async changesSince(remoteId: string, token: string): Promise<ObjectChanges> {
    this.calls.push(`changesSince ${remoteId}`);
    const then = this.states.get(token)!;
    const { objects } = this.calendars.get(remoteId)!;
    return {
      changed: [...objects].filter(([url, o]) => then.get(url) !== title(o.data)).map(([url, o]) => ({ url, etag: o.etag })),
      deleted: [...then.keys()].filter((url) => !objects.has(url)),
      token: this.fingerprint(remoteId),
    };
  }
}

/** The app starting over whatever the device keeps, with this server. */
async function boot(fake: FakeBackend) {
  vi.resetModules();
  (await import('@/lib/instance')).claimInstance({ locks: null, onWaiting: () => {} });
  const { useData } = await import('./data');
  const { outboxEntries } = await import('./outbox');
  const { registerBackend, BackendError } = await import('@/lib/backend');
  registerBackend('caldav', () => fake);
  await useData.getState().init();
  useData.setState((s) => ({ accounts: [...s.accounts.filter((a) => a.id !== USER), SERVER] }));
  const state = () => useData.getState();
  const cal = () => state().calendars.find((c) => c.remoteId === 'work')!;
  const titles = () => Object.values(state().objects[cal().id] ?? {}).map((o) => title(o.data)).sort();
  const sync = async () => {
    await state().syncAccount(USER);
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  /** The calls that `run` makes, but for the listing of the calendars. */
  const calls = async (run: () => Promise<unknown>) => {
    const from = fake.calls.length;
    await run();
    return fake.calls.slice(from).filter((c) => c !== 'listCalendars');
  };
  return { fake, BackendError, state, cal, titles, sync, calls, entries: outboxEntries };
}

async function start(fake: FakeBackend) {
  fake.addCalendar('work', { components: ['VEVENT', 'VTODO'] });
  const url = fake.seed('work', 'a', ics('a', 'Dentist'));
  const app = await boot(fake);
  await app.sync();
  const etag = () => app.state().objects[app.cal().id][url].etag;
  return { ...app, url, etag, add: async (uid: string, name: string) => (await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid, data: ics(uid, name) }]))[0] };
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

describe.each(['ctag and sync token', 'ctag', 'sync token'] as const)('a server whose %s says only what the calendar holds', (cursor) => {
  it('added here and deleted on another device before the next sync: it goes here too', async () => {
    const app = await start(new Fingerprints(cursor));
    const added = await app.add('n', 'Cinema');
    app.fake.remove('work', added);
    expect(await app.calls(app.sync)).toEqual(['getObjects work 1']);
    expect(app.titles()).toEqual(['Dentist']);
    expect(await app.calls(app.sync)).toEqual([]);
  });

  it('the same, and something else changed since', async () => {
    const app = await start(new Fingerprints(cursor));
    const added = await app.add('n', 'Cinema');
    app.fake.remove('work', added);
    app.fake.seed('work', 'b', ics('b', 'Dinner'));
    await app.sync();
    expect(app.titles()).toEqual(['Dentist', 'Dinner']);
    expect(await app.calls(app.sync)).toEqual([]);
  });

  it('changed here and turned back on another device', async () => {
    const app = await start(new Fingerprints(cursor));
    await app.state().applyOps([{ type: 'update', url: app.url, etag: app.etag(), data: ics('a', 'Dentist at noon') }]);
    app.fake.seed('work', 'a', ics('a', 'Dentist'));
    await app.sync();
    expect(app.titles()).toEqual(['Dentist']);
    expect(await app.calls(app.sync)).toEqual([]);
  });

  it('deleted here and put back on another device', async () => {
    const app = await start(new Fingerprints(cursor));
    await app.state().applyOps([{ type: 'delete', url: app.url, etag: app.etag() }]);
    app.fake.seed('work', 'a', ics('a', 'Dentist'));
    await app.sync();
    expect(app.titles()).toEqual(['Dentist']);
    expect(await app.calls(app.sync)).toEqual([]);
  });

  it('added without a connection, sent later, then deleted on another device', async () => {
    const app = await start(new Fingerprints(cursor));
    app.fake.before = () => {
      throw new app.BackendError('network', 'No connection');
    };
    const added = await app.add('n', 'Cinema');
    await app.sync().catch(() => {});
    app.fake.before = undefined;
    // Sent, but the listing that follows does not get through.
    app.fake.before = (call) => {
      if (call === 'listCalendars') throw new app.BackendError('network', 'No connection');
    };
    await app.sync().catch(() => {});
    app.fake.before = undefined;
    expect(app.entries()).toEqual([]);
    app.fake.remove('work', added);
    await app.sync();
    expect(app.titles()).toEqual(['Dentist']);
  });

  it('the app started again in between', async () => {
    const app = await start(new Fingerprints(cursor));
    const added = await app.add('n', 'Cinema');
    await new Promise((resolve) => setTimeout(resolve, 30));
    app.fake.remove('work', added);
    const next = await boot(app.fake);
    expect(next.titles()).toEqual(['Cinema', 'Dentist']);
    await next.sync();
    expect(next.titles()).toEqual(['Dentist']);
    const third = await boot(app.fake);
    expect(await third.calls(third.sync)).toEqual([]);
    expect(third.titles()).toEqual(['Dentist']);
  });
});

it('an item written here that is there is asked for once, not at every sync', async () => {
  // A cursor that did not move with the write.
  class Slow extends FakeBackend {
    async listCalendars() {
      return (await super.listCalendars()).map((c) => ({ ...c, ctag: 'same', syncToken: undefined }));
    }
  }
  const app = await start(new Slow());
  await app.add('n', 'Cinema');
  expect(await app.calls(app.sync)).toEqual(['getObjects work 1']);
  expect(await app.calls(app.sync)).toEqual([]);
  expect(app.titles()).toEqual(['Cinema', 'Dentist']);
  const next = await boot(app.fake);
  expect(await next.calls(next.sync)).toEqual([]);
});

it('an item added and taken back here between two syncs is not asked for, though the server does not name it', async () => {
  // It may leave out what came and went since the token (RFC 6578).
  class Brief extends FakeBackend {
    async changesSince(remoteId: string, token: string) {
      const all = await super.changesSince(remoteId, token);
      return all && { ...all, deleted: [] };
    }
  }
  const app = await start(new Brief());
  const added = await app.add('n', 'Cinema');
  await app.state().applyOps([{ type: 'delete', url: added, etag: app.state().objects[app.cal().id][added].etag }]);
  expect(await app.calls(app.sync)).toEqual([expect.stringMatching(/^changesSince/)]);
  expect(await app.calls(app.sync)).toEqual([]);
  expect(app.titles()).toEqual(['Dentist']);
});

it('an item with a change the server refused is not asked for at every sync', async () => {
  const app = await start(new Fingerprints('ctag'));
  const added = await app.add('n', 'Cinema');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  await app.state().applyOps([{ type: 'update', url: added, etag: app.state().objects[app.cal().id][added].etag, data: ics('n', 'Cinema at eight') }]);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  app.fake.before = (call) => {
    if (call.startsWith('putObject')) throw new app.BackendError('forbidden', 'Not allowed', { status: 403 });
  };
  await app.sync();
  expect(app.entries()).toMatchObject([{ state: 'failed' }]);
  app.fake.remove('work', added);
  await app.sync();
  expect(await app.calls(app.sync)).toEqual([]);
  expect(app.titles()).toEqual(['Cinema at eight', 'Dentist']);
});

describe.each([true, false])('a server that counts its changes (sync tokens: %s)', (tokens) => {
  it('is asked for nothing more, and an edit makes no new list of calendars', async () => {
    const app = await start(new FakeBackend({ tokens }));
    const calendars = app.state().calendars;
    const answer = [tokens ? expect.stringMatching(/^changesSince work/) : 'listObjects work'];
    const added = await app.add('n', 'Cinema');
    expect(app.state().calendars).toBe(calendars);
    expect(await app.calls(app.sync)).toEqual(answer);
    await app.state().applyOps([{ type: 'update', url: app.url, etag: app.etag(), data: ics('a', 'Dentist at noon') }]);
    expect(await app.calls(app.sync)).toEqual(answer);
    await app.state().applyOps([{ type: 'delete', url: added, etag: app.state().objects[app.cal().id][added].etag }]);
    expect(await app.calls(app.sync)).toEqual(answer);
    expect(await app.calls(app.sync)).toEqual([]);
    const next = await boot(app.fake);
    expect(await next.calls(next.sync)).toEqual([]);
  });

  it.each(['listCalendars', tokens ? 'changesSince' : 'listObjects'])('nor for an item written while a sync is under way (%s)', async (at) => {
    const app = await start(new FakeBackend({ tokens }));
    // Written before the server answers, and written after it has answered.
    for (const when of ['before', 'after'] as const) {
      app.fake.seed('work', `other-${when}`, ics(`other-${when}`, `Other ${when}`));
      const call = (app.fake as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[at].bind(app.fake);
      const spy = vi.spyOn(app.fake as unknown as Record<string, () => Promise<unknown>>, at).mockImplementationOnce(async (...args: unknown[]) => {
        if (when === 'before') await app.add(`${when}`, when);
        const answered = await call(...args);
        if (when === 'after') await app.add(`${when}`, when);
        return answered;
      });
      await app.sync();
      spy.mockRestore();
      const later = [...(await app.calls(app.sync)), ...(await app.calls(app.sync))];
      expect(later.filter((c) => c.startsWith('getObjects'))).toEqual([]);
      expect(await app.calls(app.sync)).toEqual([]);
    }
    expect(app.titles()).toEqual(['Dentist', 'Other after', 'Other before', 'after', 'before']);
  });
});
