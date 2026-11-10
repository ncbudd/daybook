// @vitest-environment jsdom
// The Agenda lists a day's tasks by due time (emulator test 2026-11-10: 12:18, 12:26, 12:18, 12:11 in store order).
import { describe, expect, it } from 'vitest';
import { byDue } from './AgendaView';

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
