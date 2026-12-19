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

  it('a newer queued edit is not clobbered when a direct write resolves (W1.1)', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'V1'));
    await app.sync();
    const etag1 = app.state().objects[app.cal().id][url].etag;
    const held = gate();
    let heldOnce = false;
    app.fake.before = (call) => {
      if (call.startsWith('putObject') && !heldOnce) {
        heldOnce = true;
        return held.wait;
      }
      return undefined;
    };
    const first = app.state().applyOps([{ type: 'update', url, etag: etag1, data: ics('a', 'V2') }]);
    await vi.waitFor(() => expect(app.fake.calls.some((c) => c.startsWith('putObject'))).toBe(true));
    // A second edit arrives while the direct write is in flight -> queued in outbox.
    await app.state().applyOps([{ type: 'update', url, etag: etag1, data: ics('a', 'V3') }]);
    expect(app.titles()).toEqual(['V3']);
    held.open();
    await first;
    // Optimistic state stays V3 and queued entry is rebased on V2's etag.
    expect(app.titles()).toEqual(['V3']);
    expect(app.entries()).toHaveLength(1);
    expect(title(app.entries()[0].data)).toBe('V3');
    expect(app.entries()[0].etag).toBeTruthy();
    expect(app.entries()[0].etag).not.toBe(etag1);
    app.fake.before = undefined;
    await app.sync();
    expect(app.onServer()).toEqual(['V3']);
    expect(app.entries()).toEqual([]);
  });

  it('flushOutbox keeps a newer folded edit on delete-404 and conflict-same-data (W1.2)', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'V1'));
    await app.sync();
    const etag1 = app.state().objects[app.cal().id][url].etag;
    app.offline();
    await app.state().applyOps([{ type: 'delete', url, etag: etag1 }]);
    await app.sync().catch(() => {});
    // Server already deleted the item (404/not-found), while user re-creates it during flush.
    const held = gate();
    app.fake.before = async (call) => {
      if (call.startsWith('deleteObject')) {
        await held.wait;
        throw new app.BackendError('not-found', 'Gone');
      }
    };
    const s = app.sync();
    await vi.waitFor(() => expect(app.fake.calls.some((c) => c.startsWith('deleteObject'))).toBe(true));
    await app.state().applyOps([{ type: 'create', calendarId: app.cal().id, uid: 'a', data: ics('a', 'Recreated') }]);
    held.open();
    await s;
    expect(app.entries()).toHaveLength(1);
    expect(app.entries()[0]).toMatchObject({ kind: 'create', etag: '', state: 'pending' });
    expect(title(app.entries()[0].data)).toBe('Recreated');
  });

  it('flushOutbox rebases a newer folded edit when conflict matches sent data (W1.2)', async () => {
    const app = await ready();
    const url = app.fake.seed('work', 'a', ics('a', 'V1'));
    await app.sync();
    const etag1 = app.state().objects[app.cal().id][url].etag;
    const v2 = ics('a', 'V2');
    const v3 = ics('a', 'V3');
    app.offline();
    await app.state().applyOps([{ type: 'update', url, etag: etag1, data: v2 }]);
    await app.sync().catch(() => {});
    // Server already has V2 (e.g. previous answer lost), so putObject conflicts with etag1.
    app.fake.seed('work', 'a', v2);
    const held = gate();
    let blocked = false;
    app.fake.before = async (call) => {
      if (call.startsWith('putObject') && !blocked) {
        blocked = true;
        await held.wait;
        throw new app.BackendError('conflict', 'Precondition failed');
      }
    };
    const s = app.sync();
    await vi.waitFor(() => expect(blocked).toBe(true));
    await app.state().applyOps([{ type: 'update', url, etag: etag1, data: v3 }]);
    held.open();
    await s;
    expect(app.titles()).toEqual(['V3']);
    expect(app.entries()).toHaveLength(1);
    expect(title(app.entries()[0].data)).toBe('V3');
    expect(app.entries()[0].state).toBe('pending');
  });

  it('loadOutbox folds in-memory entries queued while loading and persists merged list (W1.3)', async () => {
    vi.resetModules();
    const storage = await import('@/lib/storage');
    const outbox = await import('./outbox');
    const storedEntry = {
      id: 'stored-1',
      accountId: USER,
      calendarId: 'user1|work',
      url: 'https://dav.example.org/work/a.ics',
      kind: 'create' as const,
      data: ics('a', 'Old'),
      etag: '',
      at: 100,
      state: 'pending' as const,
    };
    await storage.saveQueue([storedEntry]);
    const held = gate();
    const origLoad = storage.loadQueue;
    const loadSpy = vi.spyOn(storage, 'loadQueue').mockImplementation(async () => {
      await held.wait;
      return origLoad();
    });
    const loading = outbox.loadOutbox();
    // Queue an update for the same URL while loadOutbox is still reading IDB.
    const inMem = { ...storedEntry, id: 'mem-1', kind: 'update' as const, data: ics('a', 'New'), at: 200 };
    const saving = outbox.setOutbox([inMem]);
    held.open();
    await Promise.all([loading, saving]);
    loadSpy.mockRestore();
    // Same URL was folded into one create entry with the newer data, and persisted to IDB.
    expect(outbox.outboxEntries()).toHaveLength(1);
    expect(outbox.outboxEntries()[0].kind).toBe('create');
    expect(title(outbox.outboxEntries()[0].data)).toBe('New');
    const onDisk = await storage.loadQueue<typeof storedEntry>();
    expect(onDisk).toHaveLength(1);
    expect(title(onDisk![0].data)).toBe('New');
  });

  it('withNewUid keeps VALARM UIDs and CRLF line endings intact (W1.6)', async () => {
    const { withNewUid } = await import('./data');
    const raw = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:event-1',
      'SUMMARY:Test',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'UID:alarm-1',
      'TRIGGER:-PT15M',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const replaced = withNewUid(raw, 'event-2');
    expect(replaced).toContain('\r\nUID:event-2\r\n');
    expect(replaced).toContain('\r\nUID:alarm-1\r\n');
    expect(replaced.split('\r\n').length).toBe(12);
  });
});
