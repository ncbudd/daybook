// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs, eventDataFor, expandEvent } from '@/lib/ical/events';
import { parseObject } from '@/lib/ical/parse';
import { createTaskIcs, emptyTask, readTask } from '@/lib/ical/tasks';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { applyWithUndo, deleteTask, openEditEvent, openEditTask, saveEvent, saveTask, startNewEvent, syncNow, toggleTask } from './actions';

afterEach(() => {
  useSettings.getState().update({});
  useUi.setState({ toasts: [] });
});

/** An event that was open in the editor and is gone from the store since (deleted on the server, say). */
function goneEvent() {
  const start = new Date(2026, 9, 12, 9);
  const ics = createEventIcs({ uid: 'gone', title: 'Gone', description: '', location: '', start, end: start, allDay: false, timezone: 'UTC', alarms: [], busy: true, attendees: [], categories: [] });
  const obj = parseObject({ url: 'https://dav.example.com/cal/gone.ics', etag: '"1"', calendarId: 'local|personal', data: ics })!;
  const [occ] = expandEvent(obj, new Date(2026, 9, 1), new Date(2026, 10, 1));
  return { occ, data: eventDataFor(obj, occ) };
}

describe('saving an item that is gone', () => {
  it('says so in the user\'s language', async () => {
    useData.setState({ objects: {} });
    const missing = 'The item could not be found. It may have been deleted on the server.';

    const { occ, data } = goneEvent();
    expect(await saveEvent({ mode: 'edit', data, calendarId: occ.calendarId, occurrence: occ }, data, occ.calendarId, () => {})).toBe(false);
    expect(useUi.getState().toasts.at(-1)).toMatchObject({ message: missing, kind: 'error' });

    const task = emptyTask({ uid: 'gone-task', title: 'Gone' });
    expect(await saveTask({ mode: 'edit', data: task, calendarId: 'local|tasks', objectUrl: 'https://dav.example.com/tasks/gone.ics' }, task, 'local|tasks', () => {})).toBe(false);
    expect(useUi.getState().toasts.at(-1)).toMatchObject({ message: missing, kind: 'error' });
  });
});

describe('a refresh by hand', () => {
  const DAV = { id: 'dav1', kind: 'caldav' as const, name: 'Server', serverUrl: 'https://dav.example.org/', username: 'me', password: 'secret', useProxy: false };

  it('says nothing when it worked, and why when it did not', async () => {
    const syncAccount = vi.fn(() => Promise.resolve());
    const original = useData.getState().syncAccount;
    useData.setState({ accounts: [DAV], calendars: [], syncAccount });
    try {
      await syncNow();
      expect(syncAccount).toHaveBeenCalledWith('dav1');
      expect(useUi.getState().toasts).toEqual([]);

      syncAccount.mockImplementation(() => Promise.reject(new Error('Server down')));
      await syncNow(true);
      expect(useUi.getState().toasts).toEqual([]);
      await syncNow();
      expect(useUi.getState().toasts.at(-1)).toMatchObject({ kind: 'error', message: expect.stringContaining('Server down') });
    } finally {
      useData.setState({ accounts: [], syncAccount: original });
    }
  });
});

describe('an item changed elsewhere while it is open here (audit 2026-12-21)', () => {
  const CAL = 'local|c';
  const calendar = { id: CAL, accountId: 'local', name: 'Mine', color: '#000', components: ['VEVENT' as const, 'VTODO' as const], readOnly: false, visible: true, order: 0 };
  const original = useData.getState().applyOps;
  /** The store holds what was written, as a server would. */
  const hold = (url: string, data: string) => useData.setState({ calendars: [calendar], objects: { [CAL]: { [url]: { url, etag: `"${Math.random()}"`, calendarId: CAL, data } } } });
  const held = (url: string) => useData.getState().objects[CAL]?.[url]?.data;
  const store = () =>
    useData.setState({
      applyOps: vi.fn(async (ops) =>
        ops.map((op: { type: string; url?: string; uid?: string; data?: string }) => {
          const url = op.url ?? `local://c/${op.uid}.ics`;
          const map = { ...useData.getState().objects[CAL] };
          if (op.type === 'delete') delete map[url];
          else map[url] = { url, etag: `"${Math.random()}"`, calendarId: CAL, data: op.data! };
          useData.setState({ objects: { [CAL]: map } });
          return url;
        }),
      ) as never,
    });
  afterEach(() => useData.setState({ calendars: [], objects: {}, applyOps: original }));

  const url = 'local://c/x.ics';
  const task = (over: object) => createTaskIcs(emptyTask({ uid: 'x', title: 'Bins', ...over }));

  it('keeps both changes of an event', async () => {
    store();
    const ics = (title: string, location: string) =>
      createEventIcs({ uid: 'x', title, description: '', location, start: new Date(2026, 9, 12, 9), end: new Date(2026, 9, 12, 10), allDay: false, timezone: 'UTC', alarms: [], busy: true, attendees: [], categories: [] });
    hold(url, ics('Lunch', 'Here'));
    const obj = parseObject(useData.getState().objects[CAL][url])!;
    openEditEvent(expandEvent(obj, new Date(2026, 9, 1), new Date(2026, 10, 1))[0]);
    const form = useUi.getState().eventEditor!;
    hold(url, ics('Lunch', 'There'));
    expect(await saveEvent(form, { ...form.data, title: 'Dinner' }, CAL, () => {})).toBe(true);
    expect(held(url)).toMatch(/SUMMARY:Dinner/);
    expect(held(url)).toMatch(/LOCATION:There/);
  });

  it('keeps both changes of a task, and moves a repeating one on when it is ticked in the form', async () => {
    store();
    const due = new Date();
    due.setHours(0, 0, 0, 0);
    const rrule = { freq: 'WEEKLY' as const, interval: 1 };
    hold(url, task({ due, rrule }));
    openEditTask(readTask(parseObject(useData.getState().objects[CAL][url])!)!);
    const form = useUi.getState().taskEditor!;
    hold(url, task({ due, rrule, description: 'Green one' }));
    expect(await saveTask(form, { ...form.data, title: 'Bins out', completed: true, status: 'COMPLETED', completedAt: new Date() }, CAL, () => {})).toBe(true);
    expect(held(url)).toMatch(/SUMMARY:Bins out/);
    expect(held(url)).toMatch(/DESCRIPTION:Green one/);
    expect(held(url)).not.toMatch(/STATUS:COMPLETED/);
    const now = readTask(parseObject(useData.getState().objects[CAL][url])!)!;
    expect(now.due).toEqual(new Date(due.getFullYear(), due.getMonth(), due.getDate() + 7));
    const others = Object.values(useData.getState().objects[CAL]).filter((o) => o.url !== url);
    expect(others.map((o) => /STATUS:COMPLETED/.test(o.data) && /SUMMARY:Bins out/.test(o.data))).toEqual([true]);
  });

  it('Undo leaves an item alone that was changed again since', async () => {
    store();
    hold(url, task({}));
    const undo = () => useUi.getState().toasts.findLast((x) => x.action)!.action!.run();
    const raw = () => useData.getState().objects[CAL][url];
    await applyWithUndo([{ type: 'update', url, etag: raw().etag, data: task({ title: 'Mine' }) }], 'Saved');
    hold(url, task({ title: 'Theirs' }));
    undo();
    await vi.waitFor(() => expect(useUi.getState().toasts.at(-1)).toMatchObject({ kind: 'error', message: 'It was changed again since, so it was left as it is.' }));
    expect(held(url)).toMatch(/SUMMARY:Theirs/);

    // The server's own spelling of what was saved is no such change.
    await applyWithUndo([{ type: 'update', url, etag: raw().etag, data: task({ title: 'Mine' }) }], 'Saved');
    hold(url, held(url)!.replace('SUMMARY:Mine', 'X-SERVER:1\r\nSUMMARY:Mine'));
    undo();
    await vi.waitFor(() => expect(held(url)).toMatch(/SUMMARY:Theirs/));
  });

  it('Undo of an edit does not bring an item back that was moved since', async () => {
    store();
    hold(url, task({}));
    await applyWithUndo([{ type: 'update', url, etag: '', data: task({ title: 'Mine' }) }], 'Saved');
    const moved = 'local://other/x.ics';
    hold(moved, task({ title: 'Mine' }));
    const shown = useUi.getState().toasts.length;
    useUi.getState().toasts.findLast((x) => x.action)!.action!.run();
    await vi.waitFor(() => expect(useUi.getState().toasts.slice(shown).at(-1)).toMatchObject({ kind: 'error' }));
    expect(Object.keys(useData.getState().objects[CAL])).toEqual([moved]);
  });
});

describe('completing a repeating task (Daybook)', () => {
  it('moves the task to its next date and keeps the date done as a completed task', async () => {
    const due = new Date();
    due.setHours(0, 0, 0, 0);
    const data = emptyTask({ uid: 'weight', title: 'Weight', due, dueAllDay: true, rrule: { freq: 'WEEKLY', interval: 1 } });
    const url = 'local://tasks/weight.ics';
    const ics = createTaskIcs(data);
    const applyOps = vi.fn(() => Promise.resolve([url, 'local://tasks/done.ics']));
    const original = useData.getState().applyOps;
    useData.setState({ objects: { 'local|tasks': { [url]: { url, etag: '"1"', calendarId: 'local|tasks', data: ics } } }, applyOps });
    try {
      const task = readTask(parseObject({ url, etag: '"1"', calendarId: 'local|tasks', data: ics })!)!;
      expect(task.isRecurring).toBe(true);
      await toggleTask(task);
      const ops = (applyOps.mock.calls[0] as unknown as [{ type: string; data: string }[]])[0];
      expect(ops.map((o) => o.type)).toEqual(['update', 'create']);
      expect(ops[0].data).not.toMatch(/STATUS:COMPLETED/);
      expect(ops[0].data).toMatch(/RRULE:FREQ=WEEKLY/);
      expect(ops[1].data).toMatch(/STATUS:COMPLETED/);
      expect(ops[1].data).toMatch(/SUMMARY:Weight/);
      expect(ops[1].data).not.toMatch(/RRULE/);
    } finally {
      useData.setState({ objects: {}, applyOps: original });
    }
  });

  it('refuses read-only task lists and returns false on error, true on success (W1.4)', async () => {
    const data = emptyTask({ uid: 't1', title: 'Task 1' });
    const url = 'local://tasks/t1.ics';
    const ics = createTaskIcs(data);
    const applyOps = vi.fn(() => Promise.resolve([url]));
    const original = useData.getState().applyOps;
    const task = readTask(parseObject({ url, etag: '"1"', calendarId: 'cal|ro', data: ics })!)!;
    useData.setState({
      calendars: [{ id: 'cal|ro', accountId: 'cal', name: 'Shared', color: '#000', components: ['VTODO'], readOnly: true, visible: true, order: 0 }],
      objects: { 'cal|ro': { [url]: { url, etag: '"1"', calendarId: 'cal|ro', data: ics } } },
      applyOps,
    });
    try {
      expect(await toggleTask(task)).toBe(false);
      expect(applyOps).not.toHaveBeenCalled();
      expect(useUi.getState().toasts.at(-1)?.kind).toBe('error');

      useData.setState({
        calendars: [{ id: 'cal|ro', accountId: 'cal', name: 'Shared', color: '#000', components: ['VTODO'], readOnly: false, visible: true, order: 0 }],
      });
      expect(await toggleTask(task)).toBe(true);

      applyOps.mockRejectedValueOnce(new Error('boom'));
      expect(await toggleTask(task)).toBe(false);
    } finally {
      useData.setState({ calendars: [], objects: {}, applyOps: original });
    }
  });
});

describe('a task with subtasks', () => {
  const list = (id: string, visible = true) => ({ id, accountId: 'local', name: id === 'a' ? 'Home' : 'Work', color: '#000', components: ['VTODO' as const, 'VEVENT' as const], readOnly: false, visible, order: 0 });
  const { applyOps, moveObject } = useData.getState();
  const ics = (uid: string, parentUid?: string) => createTaskIcs(emptyTask({ uid, title: uid, parentUid }));
  const raw = (uid: string, parentUid?: string) => ({ url: `local://a/${uid}.ics`, etag: '"1"', calendarId: 'a', data: ics(uid, parentUid) });
  // trip > pack > socks, and two tasks that name one another.
  const all = [raw('trip'), raw('pack', 'trip'), raw('socks', 'pack'), raw('other'), raw('x', 'y'), raw('y', 'x')];
  const task = (uid: string) => readTask(parseObject(all.find((o) => o.data.includes(`UID:${uid}\r`))!)!)!;
  const ops = vi.fn((_ops: { type: string; url?: string }[]) => Promise.resolve([] as string[]));
  const move = vi.fn((_url: string, _cal: string, _data: string, _uid: string) => Promise.resolve());

  const load = () => {
    ops.mockClear();
    move.mockClear();
    useData.setState({ calendars: [list('a'), list('b')], objects: { a: Object.fromEntries(all.map((o) => [o.url, o])) }, applyOps: ops as never, moveObject: move as never });
  };
  afterEach(() => useData.setState({ calendars: [], objects: {}, applyOps, moveObject }));

  it('takes them along to another list', async () => {
    load();
    openEditTask(task('trip'));
    const form = useUi.getState().taskEditor!;
    expect(await saveTask(form, form.data, 'b', () => {})).toBe(true);
    expect(move.mock.calls.map(([url, to]) => [url, to])).toEqual([['local://a/trip.ics', 'b'], ['local://a/pack.ics', 'b'], ['local://a/socks.ics', 'b']]);
    useUi.setState({ taskEditor: null });
  });

  it('is deleted with them, which the question says', async () => {
    load();
    const ask = async (uid: string) => {
      const answer = deleteTask(task(uid));
      const { message, resolve } = useUi.getState().confirmPrompt!;
      resolve(true);
      await answer;
      return [message, ops.mock.calls.at(-1)![0].map((o) => o.url)];
    };
    expect(await ask('trip')).toEqual(['Are you sure you want to delete "trip" and its 2 subtasks?', ['local://a/trip.ics', 'local://a/pack.ics', 'local://a/socks.ics']]);
    expect(await ask('pack')).toEqual(['Are you sure you want to delete "pack" and its subtask?', ['local://a/pack.ics', 'local://a/socks.ics']]);
    expect(await ask('other')).toEqual(['Are you sure you want to delete "other"?', ['local://a/other.ics']]);
    expect((await ask('x'))[1]).toEqual(['local://a/x.ics', 'local://a/y.ics']);
  });

  it('says where a new item went when its list is hidden', async () => {
    load();
    useData.setState({ calendars: [list('a', false)] });
    const data = emptyTask({ title: 'New' });
    await saveTask({ mode: 'create', data, calendarId: 'a' }, data, 'a', () => {});
    expect(useUi.getState().toasts.at(-1)?.message).toBe('Task created in Home, which is hidden');
  });
});

describe('a form whose save takes long', () => {
  const original = useData.getState().applyOps;
  const data = { ...emptyTask({ uid: 'n', title: 'Bins' }) };
  let answer: { ok: () => void; refuse: () => void };
  beforeEach(() => {
    vi.useFakeTimers();
    const writing = new Promise<string[]>((ok, no) => (answer = { ok: () => ok(['local://a/n.ics']), refuse: () => no(new Error('No room left on the server')) }));
    useData.setState({ calendars: [{ id: 'a', accountId: 'local', name: 'Home', color: '#000', components: ['VTODO'], readOnly: false, visible: true, order: 0 }], applyOps: () => writing });
  });
  afterEach(() => {
    vi.useRealTimers();
    useData.setState({ calendars: [], applyOps: original });
    useUi.setState({ taskEditor: null, eventEditor: null });
  });
  const last = () => useUi.getState().toasts.at(-1);

  it('closes at once, and only that form', async () => {
    const close = vi.fn();
    const saved = saveTask({ mode: 'create', data, calendarId: 'a' }, data, 'a', close);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(close).toHaveBeenCalledOnce();
    expect(last()).toBeUndefined();
    // Another form may be open by the time the server answers.
    answer.ok();
    expect(await saved).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(last()).toMatchObject({ kind: 'success', message: 'Task created' });
  });

  it('stays open when the change is refused right away', async () => {
    const close = vi.fn();
    const saved = saveTask({ mode: 'create', data, calendarId: 'a' }, data, 'a', close);
    answer.refuse();
    expect(await saved).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(close).not.toHaveBeenCalled();
    expect(last()).toMatchObject({ kind: 'error', message: 'No room left on the server', action: undefined });
  });

  it('can be opened again as it was typed when the change is refused later, without closing another form', async () => {
    const typed = { ...data, title: 'Bins and glass' };
    const state = { mode: 'edit' as const, data, calendarId: 'a', objectUrl: 'local://a/n.ics', opened: 'x' };
    useData.setState({ objects: { a: { 'local://a/n.ics': { url: 'local://a/n.ics', etag: '"1"', calendarId: 'a', data: createTaskIcs(data) } } } });
    const saved = saveTask(state, typed, 'a', () => useUi.getState().openTaskEditor(null));
    await vi.advanceTimersByTimeAsync(100);
    const other = { mode: 'create' as const, data: emptyTask({ title: 'Other' }), calendarId: 'a' };
    useUi.getState().openTaskEditor(other);
    answer.refuse();
    expect(await saved).toBe(false);
    expect(useUi.getState().taskEditor).toBe(other);
    expect(last()).toMatchObject({ kind: 'error', message: 'No room left on the server', action: { label: 'Open again' } });
    last()!.action!.run();
    expect(useUi.getState().taskEditor).toBe(other);
    useUi.getState().openTaskEditor(null);
    // `data` stays as it was: what the changes are measured from.
    expect(useUi.getState().taskEditor).toEqual({ ...state, draft: { data: typed, calendarId: 'a' } });
  });
});

describe('a new event late in the evening', () => {
  afterEach(() => vi.useRealTimers());
  it('stays on the day looked at, and goes to tomorrow only for today', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 12, 23, 45));
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    useData.setState({ calendars: [{ id: 'local|c', accountId: 'local', name: 'Mine', color: '#000', components: ['VEVENT'], readOnly: false, visible: true, order: 0 }] });
    try {
      useUi.setState({ view: 'day', date: new Date(2026, 9, 20) });
      startNewEvent();
      expect(useUi.getState().quickCreate?.start).toEqual(new Date(2026, 9, 20, 23, 30));
      useUi.setState({ view: 'day', date: new Date(2026, 9, 12), quickCreate: null });
      startNewEvent();
      expect(useUi.getState().quickCreate?.start).toEqual(new Date(2026, 9, 13, 0, 0));
    } finally {
      useUi.setState({ quickCreate: null });
      useData.setState({ calendars: [] });
      vi.unstubAllGlobals();
    }
  });
});
