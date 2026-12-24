// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs, eventDataFor, expandEvent, updateEvent } from './ical/events';
import { parseObject, type RawObject } from './ical/parse';
import { createTaskIcs, emptyTask, readTask, setTaskCompleted, updateTaskIcs } from './ical/tasks';
import type { EventData } from './ical/types';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { computeReminders, drainSwPendingDone, rescheduleReminders, toNativeReminder, waitingItems } from './reminders';
import { readPersistent, standingToken } from './persistent';
import { dealtWith, snoozedDealtWith, type SnoozedRecord, type StandingRecord } from './standing';
import { useOutbox } from '@/store/outbox';
import { taskDone, taskDoneOutcome } from '@/daybook/incoming';

const actions = vi.hoisted(() => ({ toggleTask: vi.fn(async () => true), startNewEvent: vi.fn() }));
vi.mock('@/lib/actions', () => actions);

const raw = (data: string, url = 'u.ics', calendarId = 'cal'): RawObject => ({ url, etag: '"1"', calendarId, data: data.replace(/\r?\n/g, '\r\n') });
const parse = (data: string, url?: string) => parseObject(raw(data, url))!;

const eventData = (over: Partial<EventData> = {}): EventData => ({
  uid: 'ev',
  title: 'Take the bins out',
  description: '',
  location: '',
  start: new Date(Date.now() + 2 * 3600_000),
  end: new Date(Date.now() + 3 * 3600_000),
  allDay: false,
  timezone: 'UTC',
  alarms: [15],
  busy: true,
  attendees: [],
  categories: [],
  ...over,
});

const calendar = (id: string, accountId = 'acc'): Calendar => ({ id, accountId, remoteId: id, name: id, color: '#2d772a', components: ['VEVENT', 'VTODO'], readOnly: false, visible: true, order: 0 });

describe('X-DAYBOOK-PERSISTENT', () => {
  it('is written on an event and a task, read back, and removed when off', () => {
    const ev = parse(createEventIcs({ ...eventData(), persistent: true }));
    expect(ev.data).toContain('X-DAYBOOK-PERSISTENT:TRUE');
    expect(eventDataFor(ev, { recurrenceId: undefined, start: new Date() } as never).persistent).toBe(true);
    const [off] = updateEvent(ev, { recurrenceId: undefined, start: new Date() }, { ...eventData(), persistent: false }, 'all');
    expect((off as { data: string }).data).not.toContain('X-DAYBOOK-PERSISTENT');

    const task = parse(createTaskIcs(emptyTask({ uid: 't', title: 'Pay rent', due: new Date(), persistent: true })));
    expect(readTask(task)?.persistent).toBe(true);
    expect(updateTaskIcs(task, { ...readTask(task)!, persistent: false })).not.toContain('X-DAYBOOK-PERSISTENT');
  });

  it('belongs to a series: one instance turned on turns on all, and the override carries no copy', () => {
    const start = new Date(2026, 5, 1, 9);
    const obj = parse(createEventIcs({ ...eventData({ start, end: new Date(2026, 5, 1, 10), timezone: 'floating' }), rrule: { freq: 'DAILY', interval: 1 } } as EventData));
    const occs = expandEvent(obj, new Date(2026, 5, 1), new Date(2026, 5, 5));
    const [op] = updateEvent(obj, occs[1], { ...eventDataFor(obj, occs[1]), title: 'Moved', persistent: true }, 'single');
    const after = parse((op as { data: string }).data);
    const events = after.root.getAllSubcomponents('vevent');
    expect(events.filter((c) => readPersistent(c)).length).toBe(1);
    expect(events.find((c) => readPersistent(c))!.hasProperty('recurrence-id')).toBe(false);
    expect(expandEvent(after, new Date(2026, 5, 1), new Date(2026, 5, 5)).every((o) => o.persistent)).toBe(true);
  });

  it('stays with a repeating task that moves on to its next date', () => {
    const due = new Date(Date.now() - 86400_000);
    const ics = createTaskIcs(emptyTask({ uid: 'r', title: 'Water plants', due, dueAllDay: true, rrule: { freq: 'DAILY', interval: 1 }, persistent: true } as never));
    const next = readTask(parse(setTaskCompleted(parse(ics), true)))!;
    expect(next.completed).toBe(false);
    expect(next.persistent).toBe(true);
  });
});

describe('reminders of persistent items', () => {
  it('carry the flag, the UID and whether they are a task to the native engine', () => {
    useSettings.setState({});
    const due = new Date(Date.now() + 2 * 3600_000);
    useData.setState({
      calendars: [calendar('c1')],
      objects: {
        c1: {
          e: raw(createEventIcs({ ...eventData(), persistent: true }), 'e', 'c1'),
          t: raw(createTaskIcs(emptyTask({ uid: 'task', title: 'Pay rent', due, dueAllDay: false, alarms: [10], persistent: true })), 't', 'c1'),
          plain: raw(createEventIcs(eventData({ uid: 'plain' })), 'plain', 'c1'),
        },
      },
    });
    const native = computeReminders(new Date(), 3 * 3600_000).map(toNativeReminder);
    expect(native.find((r) => r.uid === 'ev')).toMatchObject({ persistent: true, uid: 'ev' });
    expect(native.find((r) => r.uid === 'task')).toMatchObject({ persistent: true, task: true });
    expect(native.find((r) => r.uid === 'plain')?.persistent).toBeUndefined();
  });

  it('carries task identity for ordinary (non-persistent) tasks so notifications can offer Done, but not for read-only lists', () => {
    useSettings.setState({});
    const due = new Date(Date.now() + 2 * 3600_000);
    const readOnlyCal: Calendar = { ...calendar('ro'), readOnly: true };
    useData.setState({
      calendars: [calendar('c1'), readOnlyCal],
      objects: {
        c1: {
          t: raw(createTaskIcs(emptyTask({ uid: 'ordinary-task', title: 'Buy milk', due, dueAllDay: false, alarms: [10] })), 't', 'c1'),
        },
        ro: {
          r: raw(createTaskIcs(emptyTask({ uid: 'ro-task', title: 'Shared task', due, dueAllDay: false, alarms: [10] })), 'r', 'ro'),
        },
      },
    });
    const native = computeReminders(new Date(), 3 * 3600_000).map(toNativeReminder);
    expect(native.find((r) => r.uid === 'ordinary-task')).toMatchObject({ uid: 'ordinary-task', task: true });
    expect(native.find((r) => r.uid === 'ordinary-task')?.persistent).toBeUndefined();
    // Named, so that the phone knows the background refresh's reminder of it as the same one, but no task to it.
    expect(native.find((r) => r.title === 'Shared task')?.uid).toBe('ro-task');
    expect(native.find((r) => r.title === 'Shared task')?.task).toBeUndefined();
  });

  it('skips CANCELLED tasks and marks read-only persistent tasks readOnly in toNativeReminder', () => {
    useSettings.setState({});
    const due = new Date(Date.now() + 2 * 3600_000);
    const readOnlyCal: Calendar = { ...calendar('ro'), readOnly: true };
    useData.setState({
      calendars: [calendar('c1'), readOnlyCal],
      objects: {
        c1: {
          cancelled: raw(createTaskIcs(emptyTask({ uid: 'cancelled-task', title: 'Cancelled', due, dueAllDay: false, alarms: [10], status: 'CANCELLED' })), 'cancelled', 'c1'),
        },
        ro: {
          pers: raw(createTaskIcs(emptyTask({ uid: 'ro-pers', title: 'Shared persistent', due, dueAllDay: false, alarms: [10], persistent: true })), 'pers', 'ro'),
        },
      },
    });
    const reminders = computeReminders(new Date(), 3 * 3600_000);
    expect(reminders.find((r) => r.uid === 'cancelled-task')).toBeUndefined();
    const native = reminders.map(toNativeReminder);
    expect(native.find((r) => r.uid === 'ro-pers')).toMatchObject({ uid: 'ro-pers', persistent: true, task: true, readOnly: true });
  });

  it('drains daybook-pending-done from Cache Storage on web startup', async () => {
    actions.toggleTask.mockClear();
    const due = new Date(2026, 10, 20, 9);
    useData.setState({
      hydrated: true,
      calendars: [calendar('c1')],
      objects: { c1: { task: raw(createTaskIcs(emptyTask({ uid: 'sw-task', title: 'From SW', due, dueAllDay: false })), 'task', 'c1') } },
    });
    const entries = new Map<string, string>([['https://x.test/__pending/1', JSON.stringify({ cal: 'c1', uid: 'sw-task', due: due.getTime() })]]);
    const fakeCache = {
      keys: vi.fn(async () => [...entries.keys()].map((url) => ({ url }))),
      match: vi.fn(async ({ url }: { url: string }) => (entries.has(url) ? { json: async () => JSON.parse(entries.get(url)!) } : undefined)),
      delete: vi.fn(async (k: string) => entries.delete(k)),
    };
    vi.stubGlobal('caches', {
      has: vi.fn(async (name: string) => name === 'daybook-pending-done'),
      open: vi.fn(async () => fakeCache),
    });
    try {
      await drainSwPendingDone();
      await vi.waitFor(() => expect(actions.toggleTask).toHaveBeenCalledTimes(1));
      expect(entries.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a Done from Cache Storage that could not be carried out', async () => {
    actions.toggleTask.mockClear();
    actions.toggleTask.mockResolvedValueOnce(false);
    const due = new Date(2026, 10, 20, 9);
    useData.setState({
      hydrated: true,
      calendars: [calendar('c1')],
      objects: { c1: { task: raw(createTaskIcs(emptyTask({ uid: 'sw-task', title: 'From SW', due, dueAllDay: false })), 'task', 'c1') } },
    });
    const entries = new Map([['https://x.test/_pending-done/1', JSON.stringify({ cal: 'c1', uid: 'sw-task', due: due.getTime(), at: 1 })]]);
    vi.stubGlobal('caches', {
      has: async () => true,
      open: async () => ({
        keys: async () => [...entries.keys()].map((url) => ({ url })),
        match: async (k: { url: string }) => ({ json: async () => JSON.parse(entries.get(k.url)!) }),
        delete: async (k: string) => entries.delete(k),
      }),
    });
    try {
      await drainSwPendingDone();
      expect(actions.toggleTask).toHaveBeenCalledTimes(1);
      expect(entries.size).toBe(1);
      await drainSwPendingDone();
      expect(actions.toggleTask).toHaveBeenCalledTimes(2);
      expect(entries.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sweeps SW standing notifications recovered across page reloads via getNotifications', async () => {
    vi.useFakeTimers();
    const due = new Date(2026, 10, 20, 9);
    useSettings.setState({ notificationsEnabled: true });
    useData.setState({
      hydrated: true,
      accounts: [{ id: 'acc', kind: 'caldav', name: 'Fastmail', useProxy: false, lastSync: 5000 } as never],
      calendars: [calendar('c1')],
      objects: {
        c1: {
          done: raw(createTaskIcs(emptyTask({ uid: 'done-sw', title: 'Done', due, dueAllDay: false, persistent: true, completed: true, status: 'COMPLETED' })), 'done', 'c1'),
          open: raw(createTaskIcs(emptyTask({ uid: 'open-sw', title: 'Open', due, dueAllDay: false, persistent: true })), 'open', 'c1'),
        },
      },
    });
    const closeDone = vi.fn();
    const closeOpen = vi.fn();
    const swNotes = [
      { tag: `standing:c1:${standingToken('done-sw', due.getTime())}`, data: { cal: 'c1', uid: 'done-sw', due: due.getTime(), task: true, shownAt: 1000 }, close: closeDone },
      { tag: `standing:c1:${standingToken('open-sw', due.getTime())}`, data: { cal: 'c1', uid: 'open-sw', due: due.getTime(), task: true, shownAt: 1000 }, close: closeOpen },
    ];
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: vi.fn(async () => ({ getNotifications: vi.fn(async () => swNotes) })) },
    });
    try {
      rescheduleReminders();
      await vi.advanceTimersByTimeAsync(1100);
      expect(closeDone).toHaveBeenCalledTimes(1);
      expect(closeOpen).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('dealtWith', () => {
  const due = new Date(2026, 10, 20, 9);
  const record = (over: Partial<StandingRecord>): StandingRecord => ({ notice: 1, cal: 'c1', uid: 'ev', token: 'ev', task: false, shownAt: 1000, ...over });

  beforeEach(() => {
    useData.setState({
      hydrated: true,
      accounts: [{ id: 'acc', kind: 'caldav', name: 'Fastmail', useProxy: false, lastSync: 500 } as never],
      calendars: [calendar('c1')],
      objects: {
        c1: {
          ev: raw(createEventIcs({ ...eventData(), persistent: true }), 'ev', 'c1'),
          off: raw(createEventIcs(eventData({ uid: 'off' })), 'off', 'c1'),
          cancelled: raw(createEventIcs({ ...eventData({ uid: 'cancelled' }), persistent: true, status: 'CANCELLED' } as EventData), 'cancelled', 'c1'),
          task: raw(createTaskIcs(emptyTask({ uid: 'task', title: 'Pay rent', due, dueAllDay: false, persistent: true })), 'task', 'c1'),
          done: raw(createTaskIcs(emptyTask({ uid: 'done', title: 'Paid', due, dueAllDay: false, persistent: true, completed: true, status: 'COMPLETED' })), 'done', 'c1'),
        },
      },
    });
  });

  it('keeps those still wanted and drops those done, turned off, cancelled or moved on', () => {
    const records = [
      record({ notice: 1 }),
      record({ notice: 2, uid: 'off', token: 'off' }),
      record({ notice: 3, uid: 'cancelled', token: 'cancelled' }),
      record({ notice: 4, uid: 'task', token: standingToken('task', due.getTime()), task: true }),
      record({ notice: 5, uid: 'done', token: standingToken('done', due.getTime()), task: true }),
      record({ notice: 6, uid: 'task', token: standingToken('task', due.getTime() - 86400_000), task: true }),
      record({ notice: 7, cal: 'gone' }),
    ];
    expect(dealtWith(records).sort()).toEqual([2, 3, 5, 6, 7]);
  });

  it('drops a missing item only once its account synced after it was shown', () => {
    expect(dealtWith([record({ uid: 'new', token: 'new', shownAt: 1000 })])).toEqual([]);
    useData.setState({ accounts: [{ id: 'acc', kind: 'caldav', name: 'Fastmail', useProxy: false, lastSync: 2000 } as never] });
    expect(dealtWith([record({ uid: 'new', token: 'new', shownAt: 1000 })])).toEqual([1]);
  });

  it('keeps the one of a task moved, or an event made persistent, elsewhere until the app has synced too', () => {
    // The background refresh had the new due time and the new choice, and showed both; the app is opened without a network.
    const old = (ics: string) => ics.replace(/LAST-MODIFIED:\S+/g, 'LAST-MODIFIED:20200101T000000Z');
    const shownAt = Date.now();
    const account = (lastSync: number) => ({ accounts: [{ id: 'acc', kind: 'caldav', name: 'Fastmail', useProxy: false, lastSync } as never] });
    useData.setState((s) => ({
      ...account(shownAt - 3600_000),
      objects: { c1: Object.fromEntries(Object.entries(s.objects.c1).map(([url, o]) => [url, { ...o, data: old(o.data) }])) },
    }));
    const records = [
      record({ notice: 1, uid: 'task', token: standingToken('task', due.getTime() - 86400_000), task: true, shownAt }),
      record({ notice: 2, uid: 'off', token: 'off', shownAt }),
    ];
    expect(dealtWith(records)).toEqual([]);
    useData.setState(account(shownAt + 1000));
    expect(dealtWith(records)).toEqual([1, 2]);
  });

  it('judges nothing before the data is loaded', () => {
    useData.setState({ hydrated: false });
    expect(dealtWith([record({ cal: 'gone' })])).toEqual([]);
  });
});

describe('Done on a persistent notification', () => {
  beforeEach(() => actions.toggleTask.mockClear());

  it('marks the open task done, and leaves one already done or moved on alone', async () => {
    const due = new Date(2026, 10, 20, 9);
    useData.setState({
      hydrated: true,
      calendars: [calendar('c1')],
      objects: { c1: { task: raw(createTaskIcs(emptyTask({ uid: 'task', title: 'Pay rent', due, dueAllDay: false, persistent: true })), 'task', 'c1') } },
    });
    await expect(taskDone('c1', 'task', due.getTime())).resolves.toBe(true);
    expect(actions.toggleTask).toHaveBeenCalledTimes(1);
    await expect(taskDone('c1', 'task', due.getTime() + 86400_000)).resolves.toBe(false);
    expect(actions.toggleTask).toHaveBeenCalledTimes(1);
  });

  it('waits for a task a sync is still bringing, and gives up after a while', async () => {
    useData.setState({ hydrated: true, calendars: [calendar('c1')], objects: { c1: {} } });
    const waiting = taskDone('c1', 'late', undefined, 2000);
    useData.setState((s) => ({ revision: (s.revision ?? 0) + 1, objects: { c1: { late: raw(createTaskIcs(emptyTask({ uid: 'late', title: 'Late', due: new Date() })), 'late', 'c1') } } }));
    await expect(waiting).resolves.toBe(true);
    await expect(taskDone('c1', 'never', undefined, 50)).resolves.toBe(false);
  });

  it('waits for the sync when a repeating task moved on elsewhere after the last one', async () => {
    // Ticked on another device yesterday: the notification is today's, the app still has yesterday's date.
    const today = new Date(2026, 10, 20, 9);
    const task = (due: Date) => ({ c1: { daily: raw(createTaskIcs(emptyTask({ uid: 'daily', title: 'Water plants', due, dueAllDay: false })), 'daily', 'c1') } });
    const account = (lastSync: number) => ({ accounts: [{ id: 'acc', kind: 'caldav', name: 'Fastmail', useProxy: false, lastSync } as never] });
    useData.setState({ hydrated: true, syncing: {}, calendars: [calendar('c1')], ...account(1000), objects: task(new Date(2026, 10, 19, 9)) });
    const tapped = taskDoneOutcome('c1', 'daily', today.getTime(), 2000, 5000);
    useData.setState({ ...account(6000), objects: task(today) });
    await expect(tapped).resolves.toBe('done');
    // Without a network it stays queued.
    useData.setState({ ...account(1000), objects: task(new Date(2026, 10, 19, 9)) });
    await expect(taskDoneOutcome('c1', 'daily', today.getTime(), 50, 5000)).resolves.toBe('missing');
    // Synced since the tap and still another date: it has moved on.
    useData.setState(account(6000));
    await expect(taskDoneOutcome('c1', 'daily', today.getTime(), 50, 5000)).resolves.toBe('already');
  });

  it('reports failed when toggleTask returns false', async () => {
    actions.toggleTask.mockResolvedValueOnce(false);
    useData.setState({
      hydrated: true,
      calendars: [calendar('c1')],
      objects: { c1: { task: raw(createTaskIcs(emptyTask({ uid: 'task', title: 'Read-only', due: new Date() })), 'task', 'c1') } },
    });
    await expect(taskDoneOutcome('c1', 'task')).resolves.toBe('failed');
  });
});

describe('snoozed reminders', () => {
  const due = new Date(2026, 10, 20, 9);
  const task = (over = {}) => raw(createTaskIcs(emptyTask({ uid: 't', title: 'Pay rent', due, dueAllDay: false, ...over })), 't', 'c1');
  const record = (over: Partial<SnoozedRecord> = {}): SnoozedRecord => ({ key: 'k', cal: 'c1', uid: 't', start: due.getTime(), task: true, floating: false, snoozedAt: 100, ...over });
  const gone = (objects: Record<string, RawObject>, r = record(), lastSync = 200) => {
    useData.setState({ hydrated: true, accounts: [{ id: 'acc', kind: 'caldav', name: 'x', useProxy: false, lastSync }], calendars: [calendar('c1')], objects: { c1: objects } });
    return snoozedDealtWith([r]).length === 1;
  };

  it('go once the task is done, moved or deleted, and stay while it is open', () => {
    expect(gone({ t: task() })).toBe(false);
    expect(gone({ t: raw(setTaskCompleted(parseObject(task())!, true), 't', 'c1') })).toBe(true);
    expect(gone({ t: task({ due: new Date(2026, 10, 21, 9) }) })).toBe(true);
    expect(gone({})).toBe(true);
    // Not downloaded yet, perhaps.
    expect(gone({}, record(), 50)).toBe(false);
    // The clock moved, not the task.
    expect(gone({ t: task({ due: new Date(2026, 10, 20, 14) }) }, record({ floating: true }))).toBe(false);
  });

  it('stay while the copy here is older than what rang', () => {
    const now = Date.now();
    const old = (o: RawObject): RawObject => ({ ...o, data: o.data.replace(/LAST-MODIFIED:.*/, 'LAST-MODIFIED:20260101T000000Z') });
    const later = { due: new Date(2026, 10, 21, 9) };
    // Another device moved it to the time that rang; the app has yet to download that.
    expect(gone({ t: old(task(later)) }, record({ snoozedAt: now }), now - 1000)).toBe(false);
    expect(gone({ t: old(task(later)) }, record({ snoozedAt: now }), now + 1000)).toBe(true);
    // Moved here since, sent or not.
    expect(gone({ t: task(later) }, record({ snoozedAt: now - 5000 }), now - 9000)).toBe(true);
    const event = old(raw(createEventIcs(eventData({ start: later.due, end: new Date(2026, 10, 21, 10) })), 'e', 'c1'));
    expect(gone({ e: event }, record({ uid: 'ev', task: false, snoozedAt: now }), now - 1000)).toBe(false);
  });

  it('stay when the item is moved to another calendar', () => {
    const there = (o: RawObject) => useData.setState({ hydrated: true, accounts: [{ id: 'acc', kind: 'caldav', name: 'x', useProxy: false, lastSync: 200 }], calendars: [calendar('c1'), calendar('c2')], objects: { c1: {}, c2: { t: { ...o, calendarId: 'c2' } } } });
    there(task());
    expect(snoozedDealtWith([record()])).toEqual([]);
    there(raw(setTaskCompleted(parseObject(task())!, true), 't', 'c1'));
    expect(snoozedDealtWith([record()])).toEqual(['k']);
  });

  it('of an event go once it is moved or cancelled', () => {
    const event = (over: Partial<EventData> = {}) => raw(createEventIcs(eventData({ start: due, end: new Date(2026, 10, 20, 10), ...over })), 'e', 'c1');
    const r = record({ uid: 'ev', task: false });
    expect(gone({ e: event() }, r)).toBe(false);
    expect(gone({ e: event({ start: new Date(2026, 10, 20, 11), end: new Date(2026, 10, 20, 12) }) }, r)).toBe(true);
    expect(gone({ e: { ...event(), data: event().data.replace('BEGIN:VEVENT\r\n', 'BEGIN:VEVENT\r\nSTATUS:CANCELLED\r\n') } }, r)).toBe(true);
  });
});

describe('waitingItems', () => {
  it('names the items with changes not sent yet, deleted ones too', () => {
    const entry = { accountId: 'acc', calendarId: 'c1', etag: '', at: 1, state: 'pending' as const };
    useOutbox.setState({
      entries: [
        { ...entry, id: '1', url: 'a', kind: 'create', data: createEventIcs(eventData({ uid: 'new' })) },
        { ...entry, id: '2', url: 'b', kind: 'delete', uid: 'deleted' },
        { ...entry, id: '3', url: 'c', kind: 'delete', calendarId: 'c2' },
      ],
    });
    expect([...waitingItems()]).toEqual([['c1', new Set(['new', 'deleted'])], ['c2', new Set()]]);
    useOutbox.setState({ entries: [] });
  });
});
