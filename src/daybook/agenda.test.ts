import { describe, expect, it } from 'vitest';
import { createTaskIcs, emptyTask } from '@/lib/ical/tasks';
import { useData, type Calendar } from '@/store/data';
import { computeAgenda, summaryReminders } from './agenda';

describe('summaryReminders', () => {
  it('sets one a morning for the coming week, keyed by date as the phone keys them', () => {
    const now = new Date(2026, 10, 5, 8, 0); // past today's 7:00
    const r = summaryReminders(true, 7 * 60, now);
    expect(r).toHaveLength(7);
    expect(r[0]).toEqual({ key: 'daybook-summary|2026-11-06', at: new Date(2026, 10, 6, 7, 0).getTime(), title: 'Morning summary', body: '', floating: true });
    expect(summaryReminders(true, 7 * 60, new Date(2026, 10, 5, 6, 0))[0].key).toBe('daybook-summary|2026-11-05');
    expect(summaryReminders(false, 420, now)).toEqual([]);
  });
});

describe('computeAgenda', () => {
  it('omits uid for read-only tasks and skips cancelled tasks', () => {
    const now = new Date(2026, 10, 5, 8, 0);
    const due = new Date(2026, 10, 6, 10, 0);
    const cal = (id: string, readOnly: boolean): Calendar => ({ id, accountId: 'local', remoteId: id, name: id, color: '#2d772a', components: ['VTODO'], readOnly, visible: true, order: 0 });
    useData.setState({
      accounts: [],
      calendars: [cal('rw', false), cal('ro', true)],
      objects: {
        rw: {
          open: { url: 'open', etag: '"1"', calendarId: 'rw', data: createTaskIcs(emptyTask({ uid: 'open-1', title: 'Writable', due, dueAllDay: false })) },
          cancelled: { url: 'cancelled', etag: '"1"', calendarId: 'rw', data: createTaskIcs(emptyTask({ uid: 'cancel-1', title: 'Cancelled', due, dueAllDay: false, status: 'CANCELLED' })) },
        },
        ro: {
          shared: { url: 'shared', etag: '"1"', calendarId: 'ro', data: createTaskIcs(emptyTask({ uid: 'ro-1', title: 'Read-only', due, dueAllDay: false })) },
        },
      },
    });
    const items = computeAgenda(now);
    expect(items.find((i) => i.title === 'Cancelled')).toBeUndefined();
    expect(items.find((i) => i.title === 'Writable')?.uid).toBe('open-1');
    expect(items.find((i) => i.title === 'Read-only')?.uid).toBeUndefined();
  });
});
