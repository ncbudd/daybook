import { describe, expect, it } from 'vitest';
import { hasTaskPrefix, parseQuickTask, stripTaskPrefix } from './quickTask';

// Wednesday, November 4th 2026, 10:15 in the morning.
const NOW = new Date(2026, 10, 4, 10, 15);
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo, d, h, mi);
const LISTS = [
  { id: 'a|tasks', name: 'Tasks' },
  { id: 'a|home', name: 'Home' },
  { id: 'a|work', name: 'Work Projects' },
];
const task = (s: string, now = NOW) => parseQuickTask(s, LISTS, now);

describe('task prefixes', () => {
  it('recognises and strips todo:, to-do: and task: in any case', () => {
    for (const prefix of ['todo:', 'TODO:', 'to-do:', 'To-Do:', 'task:', 'Task:']) {
      expect(hasTaskPrefix(`${prefix} Buy milk`)).toBe(true);
      expect(stripTaskPrefix(`${prefix} Buy milk`)).toBe('Buy milk');
      expect(task(`${prefix} Buy milk tomorrow`)).toMatchObject({ title: 'Buy milk', due: at(2026, 10, 5) });
    }
    expect(hasTaskPrefix('Todo list')).toBe(false);
    expect(hasTaskPrefix('Review tasks')).toBe(false);
  });
});

describe('parseQuickTask', () => {
  it('reads a time typed without a colon', () => {
    const due = task('Call the bank tomorrow 1230pm');
    expect([due.title, due.due!.getHours(), due.due!.getMinutes(), due.timed]).toEqual(['Call the bank', 12, 30, true]);
  });

  it('picks a task list with #name and reports unknown ones by default', () => {
    expect(task('Water the plants #home')).toMatchObject({
      title: 'Water the plants',
      list: { id: 'a|home', name: 'Home' },
      due: undefined,
    });
    expect(task('Send invoice #work tomorrow')).toMatchObject({
      title: 'Send invoice',
      list: { id: 'a|work', name: 'Work Projects' },
      due: at(2026, 10, 5),
    });
    expect(task('Fix sink #nope tomorrow')).toMatchObject({
      title: 'Fix sink',
      list: undefined,
      unknownList: 'nope',
      due: at(2026, 10, 5),
    });
  });

  it('keeps an unknown #name in the title when keepUnknownList is set', () => {
    expect(parseQuickTask('Fix issue #beta tomorrow', LISTS, NOW, { eventFallback: false, keepUnknownList: true })).toMatchObject({
      title: 'Fix issue #beta',
      list: undefined,
      unknownList: undefined,
      due: at(2026, 10, 5),
    });
    expect(parseQuickTask('Fix sink #home tomorrow', LISTS, NOW, { eventFallback: false, keepUnknownList: true })).toMatchObject({
      title: 'Fix sink',
      list: { id: 'a|home', name: 'Home' },
      due: at(2026, 10, 5),
    });
  });

  it('reads dates, times, reminders and priority through quickParse', () => {
    expect(task('Pay rent fri at 15:30 !1h !!')).toMatchObject({
      title: 'Pay rent',
      due: at(2026, 10, 6, 15, 30),
      timed: true,
      priority: 1,
      alarms: [60],
    });
    expect(task('Read book !')).toMatchObject({
      title: 'Read book',
      due: undefined,
      timed: false,
      priority: 5,
      alarms: [],
    });
  });

  it('falls back to parseQuickEvent without place reading when quickParse finds no date', () => {
    expect(task('Pick up bread at the cafe nov 12')).toMatchObject({
      title: 'Pick up bread at the cafe',
      due: at(2026, 10, 12),
      timed: false,
    });
    expect(task('Pick up bread @ the cafe 3pm !15m')).toMatchObject({
      title: 'Pick up bread @ the cafe',
      due: at(2026, 10, 4, 15, 0),
      timed: true,
      alarms: [15],
    });
    expect(task('Pick up bread @ the cafe')).toMatchObject({
      title: 'Pick up bread @ the cafe',
      due: undefined,
      timed: false,
    });
    expect(task('Dentist nov 12 3pm !15m !!')).toMatchObject({
      title: 'Dentist',
      due: at(2026, 10, 12, 15, 0),
      timed: true,
      priority: 1,
      alarms: [15],
    });
  });

  it('can switch off the parseQuickEvent fallback for the tasks panel', () => {
    expect(parseQuickTask('Call doctor 3pm', LISTS, NOW, { eventFallback: false })).toMatchObject({
      title: 'Call doctor 3pm',
      due: undefined,
      timed: false,
    });
    expect(parseQuickTask('Buy !10m rope', LISTS, NOW, { eventFallback: false })).toMatchObject({
      title: 'Buy !10m rope',
      due: undefined,
      alarms: [],
    });
  });

  it('reads repeat phrases and starts a repeat without a date on the first fitting day, today included', () => {
    expect(task('Water the plants every fri #home')).toMatchObject({
      title: 'Water the plants',
      list: { id: 'a|home', name: 'Home' },
      due: at(2026, 10, 6),
      timed: false,
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['FR'] },
    });
    // On Friday itself, "every fri" starts today.
    const friday = new Date(2026, 10, 6, 14, 0);
    expect(task('Water the plants every fri #home', friday).due).toEqual(at(2026, 10, 6));
    expect(task('Stretch every day').due).toEqual(at(2026, 10, 4));
    expect(task('Gym every tue and thu')).toMatchObject({
      title: 'Gym',
      due: at(2026, 10, 5),
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['TU', 'TH'] },
    });
    expect(task('Rent every 1st until june')).toMatchObject({
      title: 'Rent',
      due: at(2026, 11, 1),
      rrule: { freq: 'MONTHLY', interval: 1, byMonthDay: [1], until: new Date(2027, 5, 30, 23, 59, 59) },
    });
    expect(task('Book club every first monday')).toMatchObject({
      title: 'Book club',
      due: at(2026, 11, 7),
      rrule: { freq: 'MONTHLY', interval: 1, byDay: ['1MO'] },
    });
    expect(task('Water the plants tomorrow every fri')).toMatchObject({
      title: 'Water the plants',
      due: at(2026, 10, 5),
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['FR'] },
    });
  });

  it('never ends a repeat before the first due date', () => {
    expect(task('Bills every 20th until 10th', new Date(2026, 2, 5, 9))).toMatchObject({ title: 'Bills', due: at(2026, 2, 20), rrule: { until: new Date(2026, 3, 10, 23, 59, 59) } });
    const past = task('Bills every friday until may 1 2020');
    expect(past.title).toBe('Bills until may 1 2020');
    expect(past.rrule!.until).toBeUndefined();
  });

  it('does not read plain titles or bare frequency words as repeats or dates', () => {
    expect(task('Every breath you take')).toMatchObject({ title: 'Every breath you take', due: undefined, rrule: undefined });
    expect(task('Review every document fri')).toMatchObject({ title: 'Review every document', due: at(2026, 10, 6), rrule: undefined });
    expect(task('Everyday carry list')).toMatchObject({ title: 'Everyday carry list', due: undefined, rrule: undefined });
    expect(task('Until dawn movie fri 8pm')).toMatchObject({ title: 'Until dawn movie', due: at(2026, 10, 6, 20, 0), timed: true, rrule: undefined });
    expect(task('Weekly report fri')).toMatchObject({ title: 'Weekly report', due: at(2026, 10, 6), rrule: undefined });
  });
});
