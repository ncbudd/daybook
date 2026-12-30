import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { translate } from '@/i18n';
import { makeFormatter } from '@/hooks/useFormat';
import type { Occurrence, Task } from '@/lib/ical/types';
import type { Calendar } from '@/store/data';
import {
  dayKey,
  daysTouched,
  eventDayKeys,
  formatItemTime,
  groupByDay,
  pageOrientation,
  printDays,
  shownCalendars,
  sortDayItems,
  type PrintItem,
} from './printData';

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

function occ(over: Partial<Occurrence> & { key: string; start: Date; end: Date }): Occurrence {
  return {
    objectUrl: `/cal/${over.key}.ics`,
    calendarId: 'c1',
    uid: over.key,
    title: over.key,
    location: '',
    description: '',
    allDay: false,
    busy: true,
    isRecurring: false,
    isException: false,
    alarms: [],
    floating: false,
    ...over,
  };
}

function task(over: Partial<Task> & { uid: string; due?: Date }): Task {
  return {
    objectUrl: `/tasks/${over.uid}.ics`,
    calendarId: 't1',
    etag: 'e1',
    title: over.uid,
    description: '',
    dueAllDay: false,
    completed: false,
    status: 'NEEDS-ACTION',
    priority: 0,
    percent: 0,
    categories: [],
    alarms: [],
    isRecurring: false,
    ...over,
  };
}

describe('daysTouched', () => {
  it('returns the single day for a timed event and does not spill on an exact midnight end', () => {
    const range = { start: new Date(2026, 9, 1), end: new Date(2026, 9, 31) };
    expect(daysTouched(new Date(2026, 9, 10, 9, 0), new Date(2026, 9, 10, 10, 30), range).map(dayKey)).toEqual(['2026-10-10']);
    expect(daysTouched(new Date(2026, 9, 10, 20, 0), new Date(2026, 9, 11, 0, 0), range).map(dayKey)).toEqual(['2026-10-10']);
    expect(daysTouched(new Date(2026, 9, 10, 0, 0), new Date(2026, 9, 11, 0, 0), range).map(dayKey)).toEqual(['2026-10-10']);
  });

  it('handles zero-duration events including at midnight', () => {
    const range = { start: new Date(2026, 9, 10), end: new Date(2026, 9, 12) };
    expect(daysTouched(new Date(2026, 9, 10, 0, 0), new Date(2026, 9, 10, 0, 0), range).map(dayKey)).toEqual(['2026-10-10']);
    expect(daysTouched(new Date(2026, 9, 11, 14, 0), new Date(2026, 9, 11, 14, 0), range).map(dayKey)).toEqual(['2026-10-11']);
    expect(daysTouched(new Date(2026, 9, 12, 0, 0), new Date(2026, 9, 12, 0, 0), range)).toEqual([]);
  });

  it('lists every day a multi-day event crosses, clamped to the range', () => {
    const range = { start: new Date(2026, 11, 21), end: new Date(2027, 0, 4) };
    // Saturday Dec 26 to Monday Dec 28 crosses the week boundary into the next week.
    expect(daysTouched(new Date(2026, 11, 26, 14, 0), new Date(2026, 11, 28, 10, 0), range).map(dayKey)).toEqual(['2026-12-26', '2026-12-27', '2026-12-28']);
    // Clamped on both ends when wider than the range.
    const narrow = { start: new Date(2026, 11, 27), end: new Date(2026, 11, 29) };
    expect(daysTouched(new Date(2026, 11, 25, 0, 0), new Date(2026, 11, 31, 0, 0), narrow).map(dayKey)).toEqual(['2026-12-27', '2026-12-28']);
    expect(daysTouched(new Date(2026, 11, 20, 0, 0), new Date(2026, 11, 27, 0, 0), narrow)).toEqual([]);
  });

  it('steps cleanly across the 23-hour spring-forward clock change in Europe/Berlin', () => {
    // 2026-03-29 in Europe/Berlin: clocks jump from 02:00 CET to 03:00 CEST (23-hour day).
    const range = { start: new Date(2026, 2, 27), end: new Date(2026, 3, 2) };
    // Single-day all-day event on the 23-hour day touches only March 29.
    expect(daysTouched(new Date(2026, 2, 29, 0, 0), new Date(2026, 2, 30, 0, 0), range).map(dayKey)).toEqual(['2026-03-29']);
    // Multi-day event spanning the change hits every day once at local midnight.
    const span = daysTouched(new Date(2026, 2, 28, 0, 0), new Date(2026, 2, 31, 0, 0), range);
    expect(span.map(dayKey)).toEqual(['2026-03-28', '2026-03-29', '2026-03-30']);
    expect(span.every((d) => d.getHours() === 0 && d.getMinutes() === 0)).toBe(true);
  });

  it('steps cleanly across the 25-hour fall-back clock change in Europe/Berlin', () => {
    // 2026-10-25 in Europe/Berlin: clocks fall back from 03:00 CEST to 02:00 CET (25-hour day).
    const range = { start: new Date(2026, 9, 23), end: new Date(2026, 9, 28) };
    // Single-day all-day event on the 25-hour day is never duplicated and never spills to Oct 26.
    expect(daysTouched(new Date(2026, 9, 25, 0, 0), new Date(2026, 9, 26, 0, 0), range).map(dayKey)).toEqual(['2026-10-25']);
    // Multi-day event across the fall-back day hits Sat, Sun, Mon once each.
    const span = daysTouched(new Date(2026, 9, 24, 0, 0), new Date(2026, 9, 27, 0, 0), range);
    expect(span.map(dayKey)).toEqual(['2026-10-24', '2026-10-25', '2026-10-26']);
    expect(span.every((d) => d.getHours() === 0 && d.getMinutes() === 0)).toBe(true);
    // Overnight event crossing into the repeated hour touches Saturday and Sunday.
    const overnight = daysTouched(new Date('2026-10-24T23:00:00+02:00'), new Date('2026-10-25T02:30:00+01:00'), range);
    expect(overnight.map(dayKey)).toEqual(['2026-10-24', '2026-10-25']);
  });
});

describe('sortDayItems', () => {
  const day = new Date(2026, 9, 10);
  const id = (item: PrintItem) => (item.kind === 'event' ? item.occ.key : item.task.uid);

  it('orders all-day and continuing events first, then all-day tasks, then timed items with events before tasks on a tie', () => {
    const items: PrintItem[] = [
      { kind: 'task', task: task({ uid: 't-9', due: new Date(2026, 9, 10, 9, 0) }) },
      { kind: 'event', occ: occ({ key: 'e-11', start: new Date(2026, 9, 10, 11, 0), end: new Date(2026, 9, 10, 12, 0) }) },
      { kind: 'task', task: task({ uid: 't-allday', due: new Date(2026, 9, 10, 0, 0), dueAllDay: true }) },
      { kind: 'event', occ: occ({ key: 'e-9', start: new Date(2026, 9, 10, 9, 0), end: new Date(2026, 9, 10, 10, 0) }) },
      { kind: 'event', occ: occ({ key: 'e-allday', start: new Date(2026, 9, 10, 0, 0), end: new Date(2026, 9, 11, 0, 0), allDay: true }) },
      { kind: 'event', occ: occ({ key: 'e-carried', start: new Date(2026, 9, 9, 18, 0), end: new Date(2026, 9, 10, 10, 0) }) },
      { kind: 'task', task: task({ uid: 't-8', due: new Date(2026, 9, 10, 8, 30) }) },
    ];
    expect(sortDayItems(items, day).map(id)).toEqual(['e-carried', 'e-allday', 't-allday', 't-8', 'e-9', 't-9', 'e-11']);
  });

  it('orders timed events chronologically across the repeated hour on the fall-back clock change', () => {
    const fallBack = new Date(2026, 9, 25);
    const items: PrintItem[] = [
      { kind: 'event', occ: occ({ key: 'second-0215', start: new Date('2026-10-25T02:15:00+01:00'), end: new Date('2026-10-25T02:45:00+01:00') }) },
      { kind: 'event', occ: occ({ key: 'three', start: new Date('2026-10-25T03:00:00+01:00'), end: new Date('2026-10-25T04:00:00+01:00') }) },
      { kind: 'event', occ: occ({ key: 'first-0215', start: new Date('2026-10-25T02:15:00+02:00'), end: new Date('2026-10-25T02:45:00+02:00') }) },
      { kind: 'event', occ: occ({ key: 'before', start: new Date('2026-10-25T01:30:00+02:00'), end: new Date('2026-10-25T02:00:00+02:00') }) },
    ];
    expect(sortDayItems(items, fallBack).map(id)).toEqual(['before', 'first-0215', 'second-0215', 'three']);
  });
});

describe('groupByDay, eventDayKeys and helpers', () => {
  it('places multi-day events on every day they touch and filters tasks by settings', () => {
    const range = { start: new Date(2026, 11, 25), end: new Date(2026, 11, 30) };
    const multi = occ({ key: 'trip', start: new Date(2026, 11, 26, 0, 0), end: new Date(2026, 11, 29, 0, 0), allDay: true });
    const open = task({ uid: 'open', due: new Date(2026, 11, 27, 9, 0) });
    const done = task({ uid: 'done', due: new Date(2026, 11, 27, 10, 0), completed: true, status: 'COMPLETED' });

    const withAll = groupByDay([multi], [open, done], range, { showTasks: true, showCompletedTasks: true });
    expect([...withAll.keys()].sort()).toEqual(['2026-12-26', '2026-12-27', '2026-12-28']);
    expect(withAll.get('2026-12-27')!.length).toBe(3);

    const openOnly = groupByDay([multi], [open, done], range, { showTasks: true, showCompletedTasks: false });
    expect(openOnly.get('2026-12-27')!.length).toBe(2);

    const noTasks = groupByDay([multi], [open, done], range, { showTasks: false, showCompletedTasks: true });
    expect(noTasks.get('2026-12-27')!.length).toBe(1);

    expect([...eventDayKeys([multi], range)].sort()).toEqual(['2026-12-26', '2026-12-27', '2026-12-28']);
  });

  it('chooses portrait for day and agenda, landscape for grids and tables', () => {
    expect(pageOrientation('day')).toBe('portrait');
    expect(pageOrientation('agenda')).toBe('portrait');
    expect(pageOrientation('month')).toBe('landscape');
    expect(pageOrientation('week')).toBe('landscape');
    expect(pageOrientation('days')).toBe('landscape');
    expect(pageOrientation('year')).toBe('landscape');
  });

  it('respects weekStartsOn, customDays and showWeekends in printDays', () => {
    const wed = new Date(2026, 11, 30);
    const fullWeek = printDays('week', wed, 1, true, 4);
    expect(fullWeek).toHaveLength(7);
    expect(fullWeek[0].getDay()).toBe(1);

    const workWeek = printDays('week', wed, 1, false, 4);
    expect(workWeek).toHaveLength(5);
    expect(workWeek.every((d) => d.getDay() !== 0 && d.getDay() !== 6)).toBe(true);

    const fourDays = printDays('days', wed, 1, false, 4);
    expect(fourDays).toHaveLength(4);
  });

  it('filters shownCalendars by visibility and showTasksInCalendar', () => {
    const cals: Calendar[] = [
      { id: '1', accountId: 'a', name: 'Work', color: '#1d6cd6', components: ['VEVENT'], readOnly: false, visible: true, order: 0 },
      { id: '2', accountId: 'a', name: 'Hidden', color: '#d12e2c', components: ['VEVENT'], readOnly: false, visible: false, order: 1 },
      { id: '3', accountId: 'a', name: 'Tasks', color: '#1b8037', components: ['VTODO'], readOnly: false, visible: true, order: 2 },
    ];
    expect(shownCalendars(cals, true).map((c) => c.name)).toEqual(['Work', 'Tasks']);
    expect(shownCalendars(cals, false).map((c) => c.name)).toEqual(['Work']);
  });

  it('formats times in 12h and 24h for short and range modes', () => {
    const fmt24 = makeFormatter('en', '24h');
    const fmt12 = makeFormatter('en', '12h');
    const day = new Date(2026, 11, 30);
    const ev: PrintItem = { kind: 'event', occ: occ({ key: 'm', start: new Date(2026, 11, 30, 14, 0), end: new Date(2026, 11, 30, 15, 30) }) };
    expect(formatItemTime(ev, day, fmt24, t, 'short')).toContain('14:00');
    expect(formatItemTime(ev, day, fmt12, t, 'short')).toMatch(/2:00\s*PM/i);
    expect(formatItemTime(ev, day, fmt24, t, 'range')).toContain('14:00');
    expect(formatItemTime(ev, day, fmt24, t, 'range')).toContain('15:30');

    const allDay: PrintItem = { kind: 'event', occ: occ({ key: 'a', start: new Date(2026, 11, 30), end: new Date(2026, 11, 31), allDay: true }) };
    expect(formatItemTime(allDay, day, fmt24, t, 'short')).toBe('');
    expect(formatItemTime(allDay, day, fmt24, t, 'range')).toBe('All day');

    const multi: PrintItem = { kind: 'event', occ: occ({ key: 'x', start: new Date(2026, 11, 29, 18, 0), end: new Date(2026, 11, 31, 9, 0) }) };
    expect(formatItemTime(multi, new Date(2026, 11, 29), fmt24, t, 'range')).toMatch(/18:00\s*–/);
    expect(formatItemTime(multi, new Date(2026, 11, 30), fmt24, t, 'range')).toBe('All day');
    expect(formatItemTime(multi, new Date(2026, 11, 31), fmt24, t, 'range')).toMatch(/–\s*09:00/);
  });

  it('keeps #print-root hidden on screen and forces white paper, black ink and print breaks in index.css', () => {
    const css = readFileSync(new URL('../../styles/index.css', import.meta.url), 'utf8');
    expect(css).toMatch(/#print-root\s*\{\s*display:\s*none;/);
    expect(css).toContain('@media print');
    expect(css).toContain('body[data-printing] > :not(#print-root)');
    expect(css).toContain('color-scheme: light !important');
    expect(css).toContain('font-size: 16px !important');
    expect(css).toContain('background: #ffffff !important');
    expect(css).toContain('color: #000000 !important');
    expect(css).toContain('height: auto !important');
    expect(css).toContain('overflow: visible !important');
    expect(css).toContain('print-color-adjust: exact');
    expect(css).toContain('break-inside: avoid');
    expect(css).toContain('break-after: avoid');
  });
});
