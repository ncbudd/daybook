import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseObject } from './parse';
import { createTaskIcs, emptyTask, moveTaskIcs, readTask, setTaskCompleted, tasksInRange, updateTaskIcs } from './tasks';
import type { TaskData } from './types';

// One date of a repeating task moved on its own (a snooze, a drag onto another day): the dates after it stay
// where the rule puts them.
let n = 0;
const obj = (data: string) => parseObject({ url: 'https://x.test/t/1.ics', etag: `"${n++}"`, calendarId: 't', data: data.replace(/\r?\n/g, '\r\n') })!;
const task = (over: Partial<TaskData>) => obj(createTaskIcs(emptyTask({ uid: 'x', title: 'Rent', ...over })));
const move = (o: ReturnType<typeof obj>, due: Date, over: Partial<TaskData> = {}) => obj(moveTaskIcs(o, { ...readTask(o)!, due, ...over }));
const done = (o: ReturnType<typeof obj>) => obj(setTaskCompleted(o, true));
const due = (o: ReturnType<typeof obj>) => readTask(o)!.due!;
const day = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 5, 8));
});
afterEach(() => vi.useRealTimers());

describe('a date of a repeating task moved on its own', () => {
  it.each([
    ['monthly', { freq: 'MONTHLY' as const, interval: 1 }, 6, '2026-12-5'],
    ['weekly', { freq: 'WEEKLY' as const, interval: 1 }, 7, '2026-11-12'],
    ['yearly', { freq: 'YEARLY' as const, interval: 1 }, 20, '2027-11-5'],
    ['every third day', { freq: 'DAILY' as const, interval: 3 }, 6, '2026-11-8'],
    // Moved past dates the rule gives: those are over with it.
    ['daily, put off by three days', { freq: 'DAILY' as const, interval: 1 }, 8, '2026-11-9'],
  ])('%s: goes on from the date its rule gave', (_, rrule, to, next) => {
    const moved = move(task({ due: new Date(2026, 10, 5), dueAllDay: true, rrule }), new Date(2026, 10, to));
    expect(day(due(moved))).toBe(`2026-11-${to}`);
    const after = done(moved);
    expect(day(due(after))).toBe(next);
    // Nothing is left of the move.
    expect(after.data).not.toMatch(/X-DAYBOOK-(MOVED|RULE)/);
  });

  it('brought forward, the date the rule gave is used up with it', () => {
    vi.setSystemTime(new Date(2026, 10, 3, 8));
    const moved = move(task({ due: new Date(2026, 10, 5), dueAllDay: true, rrule: { freq: 'MONTHLY', interval: 1 } }), new Date(2026, 10, 3));
    expect(day(due(done(moved)))).toBe('2026-12-5');
  });

  it('moved twice, still goes on from the date its rule gave', () => {
    const twice = move(move(task({ due: new Date(2026, 10, 5), dueAllDay: true, rrule: { freq: 'MONTHLY', interval: 1 } }), new Date(2026, 10, 6)), new Date(2026, 10, 9));
    expect(day(due(done(twice)))).toBe('2026-12-5');
  });

  it('snoozed to an hour of today, an all-day task is an all-day one again on its next date', () => {
    const o = task({ due: new Date(2026, 10, 5), dueAllDay: true, rrule: { freq: 'WEEKLY', interval: 1 } });
    const moved = move(o, new Date(2026, 10, 5, 15), { dueAllDay: false });
    expect(readTask(moved)).toMatchObject({ dueAllDay: false, due: new Date(2026, 10, 5, 15) });
    expect(readTask(done(moved))).toMatchObject({ dueAllDay: true, due: new Date(2026, 10, 12) });
  });

  it('keeps the start before the due date on the next one', () => {
    const o = task({ start: new Date(2026, 10, 3), due: new Date(2026, 10, 5), dueAllDay: true, rrule: { freq: 'WEEKLY', interval: 1 } });
    const next = readTask(done(move(o, new Date(2026, 10, 6))))!;
    expect([day(next.start!), day(next.due!)]).toEqual(['2026-11-10', '2026-11-12']);
  });

  it('counts the date done once', () => {
    const o = task({ due: new Date(2026, 10, 5), dueAllDay: true, rrule: { freq: 'WEEKLY', interval: 1, count: 2 } });
    const second = done(move(o, new Date(2026, 10, 6)));
    expect(second.data).toMatch(/RRULE:FREQ=WEEKLY;COUNT=1/);
    expect(day(due(second))).toBe('2026-11-12');
    expect(readTask(done(second))!.completed).toBe(true);
  });

  it('moved back to its own date, is as it was', () => {
    const o = task({ due: new Date(2026, 10, 5), dueAllDay: true, rrule: { freq: 'WEEKLY', interval: 1 } });
    const back = move(move(o, new Date(2026, 10, 6)), new Date(2026, 10, 5));
    expect(back.data).not.toMatch(/X-DAYBOOK-(MOVED|RULE)/);
  });

  it('shows the later dates where the rule puts them', () => {
    const o = move(task({ due: new Date(2026, 10, 5), dueAllDay: true, rrule: { freq: 'WEEKLY', interval: 1 } }), new Date(2026, 10, 6));
    const shown = tasksInRange([readTask(o)!], new Date(2026, 10, 1), new Date(2026, 11, 1), false).map((t) => day(t.due!));
    expect(shown).toEqual(['2026-11-6', '2026-11-12', '2026-11-19', '2026-11-26']);
  });

  it('repeats from the new date once it is given in the form', () => {
    const o = move(task({ due: new Date(2026, 10, 5), dueAllDay: true, rrule: { freq: 'WEEKLY', interval: 1 } }), new Date(2026, 10, 6));
    const edited = obj(updateTaskIcs(o, { ...readTask(o)!, due: new Date(2026, 10, 7) }));
    expect(edited.data).not.toMatch(/X-DAYBOOK-(MOVED|RULE)/);
    expect(day(due(done(edited)))).toBe('2026-11-14');
    // A new title alone changes nothing about it.
    expect(day(due(done(obj(updateTaskIcs(o, { ...readTask(o)!, title: 'Rent and water' })))))).toBe('2026-11-12');
    // Nor does a new rule keep the old one's dates.
    const daily = obj(updateTaskIcs(o, { ...readTask(o)!, rrule: { freq: 'DAILY', interval: 2 } }));
    expect(day(due(done(daily)))).toBe('2026-11-8');
  });

  it('ignores what another app left behind or a hand wrote wrong', () => {
    const o = move(task({ due: new Date(2026, 10, 5), dueAllDay: true, rrule: { freq: 'WEEKLY', interval: 1 } }), new Date(2026, 10, 6));
    // Another app moved the task since: its date is the one that counts.
    const elsewhere = obj(o.data.replace(/^DUE;VALUE=DATE:\d+/m, 'DUE;VALUE=DATE:20261110'));
    expect(day(due(done(elsewhere)))).toBe('2026-11-17');
    const broken = obj(o.data.replace(/^(X-DAYBOOK-RULE-DUE[^:]*):.*$/m, '$1:soon'));
    expect(readTask(broken)!.ruleDate).toBeUndefined();
    expect(day(due(done(broken)))).toBe('2026-11-13');
  });

  it('leaves a task that does not repeat without marks', () => {
    expect(move(task({ due: new Date(2026, 10, 5), dueAllDay: true }), new Date(2026, 10, 6)).data).not.toMatch(/X-DAYBOOK-(MOVED|RULE)/);
  });
});
