// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs, eventDataFor, expandEvent } from '@/lib/ical/events';
import { parseObject } from '@/lib/ical/parse';
import { createTaskIcs, emptyTask, readTask } from '@/lib/ical/tasks';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { saveEvent, saveTask, syncNow, toggleTask } from './actions';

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
    expect(await saveEvent({ mode: 'edit', data, calendarId: occ.calendarId, occurrence: occ }, data, occ.calendarId)).toBe(false);
    expect(useUi.getState().toasts.at(-1)).toMatchObject({ message: missing, kind: 'error' });

    const task = emptyTask({ uid: 'gone-task', title: 'Gone' });
    expect(await saveTask({ mode: 'edit', data: task, calendarId: 'local|tasks', objectUrl: 'https://dav.example.com/tasks/gone.ics' }, task, 'local|tasks')).toBe(false);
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
