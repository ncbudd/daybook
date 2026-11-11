// @vitest-environment jsdom
// The Agenda lists a day's tasks by due time (emulator test 2026-11-10: 12:18, 12:26, 12:18, 12:11 in store order).
import { describe, expect, it } from 'vitest';
import { byDue, byTime, type Row } from './AgendaView';

const at = (h: number, m: number) => new Date(2026, 10, 10, h, m);

describe('Agenda task order', () => {
  it('puts a day’s tasks in due-time order, keeping equal times as they came', () => {
    const tasks = [
      { id: 'b', due: at(0, 18) },
      { id: 'f', due: at(0, 26) },
      { id: 'd', due: at(0, 18) },
      { id: 'a', due: at(0, 11) },
      { id: 'allDay', due: at(0, 0) },
    ];
    expect(byDue(tasks).map((t) => t.id)).toEqual(['allDay', 'a', 'b', 'd', 'f']);
    // The input is left as it was.
    expect(tasks[0].id).toBe('b');
  });
});

describe('Agenda day order', () => {
  const ev = (id: string, start: Date, allDay = false) => ({ kind: 'event', occ: { key: id, start, end: new Date(start.getTime() + 36e5), allDay } }) as unknown as Row;
  const task = (id: string, due: Date, dueAllDay = false) => ({ kind: 'task', task: { id, due, dueAllDay } }) as unknown as Row;
  const id = (r: Row) => (r.kind === 'event' ? r.occ.key : (r.task as unknown as { id: string }).id);
  const day = new Date(2026, 10, 10);

  it('lists untimed items first, then events and tasks together by time, events first on a tie', () => {
    const rows = [
      task('t-9', at(9, 0)),
      ev('e-10', at(10, 0)),
      task('t-allday', at(0, 0), true),
      ev('e-9', at(9, 0)),
      ev('e-allday', at(0, 0), true),
      ev('e-carried', new Date(2026, 10, 9, 22, 0)),
      task('t-8', at(8, 30)),
    ];
    expect(byTime(rows, day).map(id)).toEqual(['e-allday', 'e-carried', 't-allday', 't-8', 'e-9', 't-9', 'e-10']);
  });

  it('keeps equal rows in the order they came', () => {
    const rows = [task('a', at(9, 0)), task('b', at(9, 0)), ev('x', at(9, 0)), ev('y', at(9, 0))];
    expect(byTime(rows, day).map(id)).toEqual(['x', 'y', 'a', 'b']);
  });
});
