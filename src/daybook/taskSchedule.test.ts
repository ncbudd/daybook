import { describe, expect, it } from 'vitest';
import type { Task } from '@/lib/ical/types';
import { caughtUp, dropOnDay, movedTaskData, snoozeChoices } from './taskSchedule';

function task(over: Partial<Task> = {}): Task {
  return {
    uid: 'u',
    title: 'Weight',
    description: '',
    dueAllDay: true,
    completed: false,
    status: 'NEEDS-ACTION',
    priority: 0,
    percent: 0,
    categories: [],
    alarms: [],
    objectUrl: '/t.ics',
    calendarId: 'c',
    etag: '',
    isRecurring: false,
    ...over,
  };
}

const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);

describe('snoozeChoices', () => {
  it('offers later today, tomorrow, the weekend and next week on a weekday morning', () => {
    // Thursday 5 November 2026, 10:10
    const c = snoozeChoices(task({ due: at(2026, 11, 5) }), at(2026, 11, 5, 10, 10));
    expect(c.map((x) => x.id)).toEqual(['later', 'tomorrow', 'weekend', 'nextWeek']);
    expect(c[0]).toMatchObject({ due: at(2026, 11, 5, 13, 30), allDay: false });
    expect(c[1]).toMatchObject({ due: at(2026, 11, 6), allDay: true });
    expect(c[2]).toMatchObject({ due: at(2026, 11, 7), allDay: true });
    expect(c[3]).toMatchObject({ due: at(2026, 11, 9), allDay: true });
  });

  it('keeps the time of day of a timed task', () => {
    const c = snoozeChoices(task({ due: at(2026, 11, 5, 8, 0), dueAllDay: false }), at(2026, 11, 5, 21, 0));
    expect(c.map((x) => x.id)).toEqual(['tomorrow', 'weekend', 'nextWeek']);
    expect(c[0]).toMatchObject({ due: at(2026, 11, 6, 8, 0), allDay: false });
  });

  it('has no weekend from Friday on, and next week is the coming Monday (on a Sunday the one after)', () => {
    const fri = snoozeChoices(task(), at(2026, 11, 6, 9));
    expect(fri.map((x) => x.id)).toEqual(['later', 'tomorrow', 'nextWeek']);
    expect(fri[2].due).toEqual(at(2026, 11, 9));
    // On a Sunday the coming Monday is tomorrow already: next week is the Monday after.
    const sun = snoozeChoices(task(), at(2026, 11, 8, 9));
    expect(sun[2].due).toEqual(at(2026, 11, 16));
    // ...so a task due tomorrow still has a choice that moves it, at any hour.
    expect(snoozeChoices(task({ due: at(2026, 11, 9), dueAllDay: true }), at(2026, 11, 8, 21)).map((x) => x.id)).toEqual(['nextWeek']);
    const mon = snoozeChoices(task(), at(2026, 11, 9, 9));
    expect(mon.find((x) => x.id === 'nextWeek')!.due).toEqual(at(2026, 11, 16));
  });
});

describe('caughtUp', () => {
  // Thursday 5 November 2026, 14:30.
  const now = at(2026, 11, 5, 14, 30);

  it('keeps a day-long task day-long, and a time of day that is still to come', () => {
    expect(caughtUp(task({ due: at(2026, 11, 2) }), at(2026, 11, 5), now)).toEqual({ due: at(2026, 11, 5), allDay: true });
    expect(caughtUp(task({ due: at(2026, 11, 2, 18), dueAllDay: false }), at(2026, 11, 5), now)).toEqual({ due: at(2026, 11, 5, 18), allDay: false });
  });

  it('puts one whose time has passed today on today without a time, and on tomorrow with it', () => {
    const late = task({ due: at(2026, 11, 5, 9), dueAllDay: false });
    expect(caughtUp(late, at(2026, 11, 5), now)).toEqual({ due: at(2026, 11, 5), allDay: true });
    expect(caughtUp(late, at(2026, 11, 6), now)).toEqual({ due: at(2026, 11, 6, 9), allDay: false });
  });
});

describe('snoozeChoices for a task due later', () => {
  it('leaves out the choice that would not move it', () => {
    const c = snoozeChoices(task({ due: at(2026, 11, 6) }), at(2026, 11, 5, 10, 10));
    expect(c.map((x) => x.id)).toEqual(['later', 'weekend', 'nextWeek']);
  });
});

describe('movedTaskData', () => {
  it('moves the start with the due date', () => {
    const t = task({ start: at(2026, 11, 3), due: at(2026, 11, 5) });
    const moved = movedTaskData(t, at(2026, 11, 10), true);
    expect(moved.start).toEqual(at(2026, 11, 8));
    expect(moved.due).toEqual(at(2026, 11, 10));
  });

  it('keeps the start on its day, and its hour, across the change of the clocks', () => {
    // Berlin: 28 March 2027 has 23 hours, 31 October 2027 has 25.
    expect(movedTaskData(task({ start: at(2027, 3, 27), due: at(2027, 3, 28) }), at(2027, 3, 29), true).start).toEqual(at(2027, 3, 28));
    expect(movedTaskData(task({ start: at(2027, 10, 30), due: at(2027, 10, 31) }), at(2027, 11, 1), true).start).toEqual(at(2027, 10, 31));
    const timed = task({ start: at(2027, 3, 26, 9), due: at(2027, 3, 27, 17), dueAllDay: false });
    expect(movedTaskData(timed, at(2027, 3, 29, 18, 30), false).start).toEqual(at(2027, 3, 28, 10, 30));
  });

  it('never pulls the start to the day before when the time goes or gets earlier', () => {
    // Start picked as a date, due the same day at 9.
    const t = task({ start: at(2026, 12, 29), due: at(2026, 12, 29, 9), dueAllDay: false });
    expect(movedTaskData(t, at(2026, 12, 30), true)).toMatchObject({ start: at(2026, 12, 30), due: at(2026, 12, 30), dueAllDay: true });
    expect(movedTaskData(t, at(2026, 12, 30, 8), false)).toMatchObject({ start: at(2026, 12, 30), due: at(2026, 12, 30, 8), dueAllDay: false });
    // A start with an hour of its own loses it with the due time, and keeps its distance in days.
    const hours = task({ start: at(2026, 12, 28, 7), due: at(2026, 12, 29, 9), dueAllDay: false });
    expect(movedTaskData(hours, at(2026, 12, 30), true).start).toEqual(at(2026, 12, 29));
  });

  it('turns a day-long task into a timed one', () => {
    const moved = movedTaskData(task({ due: at(2026, 11, 5) }), at(2026, 11, 6, 15, 0), false);
    expect(moved).toMatchObject({ due: at(2026, 11, 6, 15, 0), dueAllDay: false, start: undefined });
  });

  it('gives a task without a date one', () => {
    expect(movedTaskData(task(), at(2026, 11, 6), true)).toMatchObject({ due: at(2026, 11, 6), dueAllDay: true });
  });
});

describe('dropOnDay', () => {
  it('keeps the time of a timed task and makes an undated one day-long', () => {
    expect(dropOnDay(task({ due: at(2026, 11, 5, 14, 15), dueAllDay: false }), at(2026, 11, 12))).toEqual({ due: at(2026, 11, 12, 14, 15), allDay: false });
    expect(dropOnDay(task(), at(2026, 11, 12, 9))).toEqual({ due: at(2026, 11, 12), allDay: true });
  });
});

describe('completed tasks in the list (Daybook)', () => {
  it('come newest first, by when they were completed', async () => {
    const { sortTasks } = await import('@/lib/ical/tasks');
    const done = (title: string, completedAt: Date, due?: Date) => task({ title, completed: true, status: 'COMPLETED', completedAt, due });
    const sorted = sortTasks([done('Old', at(2026, 10, 1), at(2026, 12, 1)), task({ title: 'Open' }), done('Weight', at(2026, 11, 5, 12), at(2026, 11, 5)), done('Mid', at(2026, 11, 2))]);
    expect(sorted.map((x) => x.title)).toEqual(['Open', 'Weight', 'Mid', 'Old']);
  });
});
