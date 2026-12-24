import { describe, expect, it } from 'vitest';
import { emptyTask } from '@/lib/ical/tasks';
import type { Task } from '@/lib/ical/types';
import { buildGroups, completionDay, listCounts, smartListOf, smartListOr, sortBy, startAfterDue, taskSortOr } from './taskLists';

// Tests run in Europe/Berlin (vite.config.ts); dates are local wall-clock.
const NOW = new Date(2026, 10, 9, 14, 30); // Mon 9 Nov 2026, 2:30 PM
const day = (n: number, h = 0, m = 0) => new Date(2026, 10, 9 + n, h, m);

let n = 0;
function task(title: string, over: Partial<Task> = {}): Task {
  n += 1;
  return { ...emptyTask({ title }), objectUrl: `t${n}.ics`, calendarId: 'c', etag: '1', isRecurring: false, ...over };
}

describe('smartListOf', () => {
  it('puts a task due today, or overdue, in Today', () => {
    expect(smartListOf(task('a', { due: day(0), dueAllDay: true }), NOW)).toBe('today');
    expect(smartListOf(task('b', { due: day(0, 9), dueAllDay: false }), NOW)).toBe('today');
    expect(smartListOf(task('c', { due: day(0, 18), dueAllDay: false }), NOW)).toBe('today');
    expect(smartListOf(task('d', { due: day(-5), dueAllDay: true }), NOW)).toBe('today');
  });

  it('takes a task called off in another app for done', () => {
    expect(smartListOf(task('a', { due: day(0), status: 'CANCELLED' }), NOW)).toBe('done');
  });

  it('puts a task due later in Upcoming and one with no date in Anytime', () => {
    expect(smartListOf(task('a', { due: day(1), dueAllDay: true }), NOW)).toBe('upcoming');
    expect(smartListOf(task('b', { due: day(30, 9), dueAllDay: false }), NOW)).toBe('upcoming');
    expect(smartListOf(task('c'), NOW)).toBe('anytime');
  });

  it('keeps a task whose start date has not come out of Today, whatever its due date', () => {
    expect(smartListOf(task('a', { due: day(0), dueAllDay: true, start: day(2) }), NOW)).toBe('upcoming');
    expect(smartListOf(task('b', { start: day(1) }), NOW)).toBe('upcoming');
    expect(smartListOf(task('c', { due: day(-1), dueAllDay: true, start: day(1) }), NOW)).toBe('upcoming');
  });

  it('brings a task into Today once its start date has come', () => {
    expect(smartListOf(task('a', { start: day(0) }), NOW)).toBe('today');
    expect(smartListOf(task('b', { start: day(-3) }), NOW)).toBe('today');
    expect(smartListOf(task('c', { due: day(5), dueAllDay: true, start: day(0) }), NOW)).toBe('upcoming');
    expect(smartListOf(task('d', { due: day(0, 17), dueAllDay: false, start: day(-1) }), NOW)).toBe('today');
  });

  it('puts a completed task in Done, whatever its dates', () => {
    expect(smartListOf(task('a', { completed: true, due: day(0), dueAllDay: true }), NOW)).toBe('done');
  });

  it('puts every task in exactly one list', () => {
    const tasks = [task('a'), task('b', { due: day(0), dueAllDay: true }), task('c', { start: day(3) }), task('d', { completed: true })];
    const counts = listCounts(tasks, NOW);
    expect(counts).toEqual({ today: 1, upcoming: 1, anytime: 1, done: 1 });
  });
});

describe('buildGroups', () => {
  it('splits Today into overdue, today and ready to start, in that order', () => {
    const groups = buildGroups(
      [task('ready', { start: day(-1) }), task('now', { due: day(0, 17), dueAllDay: false }), task('late', { due: day(-2), dueAllDay: true }), task('earlier today', { due: day(0, 9), dueAllDay: false }), task('allday', { due: day(0), dueAllDay: true })],
      'today',
      NOW,
    );
    expect(groups.map((g) => [g.kind, g.tasks.map((x) => x.title)])).toEqual([
      ['overdue', ['late', 'earlier today']],
      ['today', ['allday', 'now']],
      ['started', ['ready']],
    ]);
  });

  it('splits Upcoming into tomorrow and later, placing a deferred task by its start', () => {
    const groups = buildGroups([task('far', { due: day(20), dueAllDay: true }), task('tomorrow', { due: day(1, 10), dueAllDay: false }), task('deferred', { due: day(0), dueAllDay: true, start: day(1) }), task('starts later', { start: day(9) })], 'upcoming', NOW);
    expect(groups.map((g) => [g.kind, g.tasks.map((x) => x.title)])).toEqual([
      ['tomorrow', ['deferred', 'tomorrow']],
      ['upcoming', ['starts later', 'far']],
    ]);
  });

  it('puts the tasks with no date in one group, and leaves empty groups out', () => {
    expect(buildGroups([task('a'), task('b')], 'anytime', NOW).map((g) => [g.kind, g.tasks.length])).toEqual([['noDate', 2]]);
    expect(buildGroups([], 'today', NOW)).toEqual([]);
  });

  it('groups Done by completion day, newest day and newest task first', () => {
    const groups = buildGroups(
      [
        task('mon early', { completed: true, completedAt: day(0, 8) }),
        task('mon late', { completed: true, completedAt: day(0, 12) }),
        task('sat', { completed: true, completedAt: day(-2, 23, 59) }),
        task('no time', { completed: true, modified: day(-1, 10) }),
        task('unknown', { completed: true }),
      ],
      'done',
      NOW,
    );
    expect(groups.map((g) => [g.id, g.tasks.map((x) => x.title)])).toEqual([
      ['done:2026-11-09', ['mon late', 'mon early']],
      ['done:2026-11-08', ['no time']],
      ['done:2026-11-07', ['sat']],
      ['done:earlier', ['unknown']],
    ]);
    expect(groups[0].day).toEqual(day(0));
    expect(completionDay(task('x', { completed: true, completedAt: day(0, 23, 30) }))).toEqual(day(0));
  });
});

describe('sortBy', () => {
  const a = task('Banana', { due: day(2), dueAllDay: true, priority: 9, created: day(-3) });
  const b = task('apple', { due: day(1), dueAllDay: true, priority: 0, created: day(-1) });
  const c = task('Cherry', { due: day(1), dueAllDay: true, priority: 1, created: day(-2) });
  const d = task('date-less', { priority: 5, created: day(-9) });

  it('sorts by date, then priority, with undated last', () => {
    expect(sortBy([d, a, b, c], 'date', NOW).map((x) => x.title)).toEqual(['Cherry', 'apple', 'Banana', 'date-less']);
  });

  it('sorts by priority (high first, none last), then date', () => {
    expect(sortBy([d, a, b, c], 'priority', NOW).map((x) => x.title)).toEqual(['Cherry', 'date-less', 'Banana', 'apple']);
  });

  it('sorts by title without regard to case', () => {
    expect(sortBy([a, b, c, d], 'title', NOW).map((x) => x.title)).toEqual(['apple', 'Banana', 'Cherry', 'date-less']);
  });

  it('sorts by newest first', () => {
    expect(sortBy([a, b, c, d], 'created', NOW).map((x) => x.title)).toEqual(['apple', 'Cherry', 'Banana', 'date-less']);
  });

  it('does not change the list it is given', () => {
    const list = [a, b];
    sortBy(list, 'title', NOW);
    expect(list).toEqual([a, b]);
  });
});

describe('stored choices and the start date check', () => {
  it('falls back to the default for a value that is not one of ours', () => {
    expect(smartListOr('upcoming')).toBe('upcoming');
    expect(smartListOr('nonsense')).toBe('today');
    expect(smartListOr(undefined)).toBe('today');
    expect(taskSortOr('title')).toBe('title');
    expect(taskSortOr(3)).toBe('date');
  });

  it('knows a start after the due date', () => {
    expect(startAfterDue({ start: day(2), due: day(1) })).toBe(true);
    expect(startAfterDue({ start: day(1, 18), due: day(1, 9) })).toBe(false);
    expect(startAfterDue({ start: day(1) })).toBe(false);
    expect(startAfterDue({ due: day(1) })).toBe(false);
  });
});
