import { describe, expect, it } from 'vitest';
import { setMinutesOfDay, stepDate, viewRange, wallMinutes, weekNumber, weekOfDays } from './date';

describe('week numbers', () => {
  it('are the ISO ones whatever day the week begins on', () => {
    // Sunday 27 Dec 2026 to Saturday 2 Jan 2027 is week 53 (Monday the 28th to Sunday the 3rd).
    for (const first of [new Date(2026, 11, 26), new Date(2026, 11, 27), new Date(2026, 11, 28)]) expect(weekNumber(first)).toBe(53);
    expect(weekNumber(new Date(2027, 0, 3))).toBe(1);
    expect(weekNumber(new Date(2026, 9, 11))).toBe(42);
    expect(weekNumber(new Date(2026, 9, 12))).toBe(42);
    // A few days shown from a Friday on are in that Friday's week; a whole week has the number of its Thursday.
    const shown = (first: Date, n: number) => weekOfDays(Array.from({ length: n }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i)));
    for (const n of [2, 3, 4, 5]) expect(shown(new Date(2026, 11, 4), n)).toBe(49);
    for (let day = 1; day <= 7; day++) expect(shown(new Date(2026, 11, day), 7)).toBe(weekNumber(new Date(2026, 11, day)));
  });
});

// Tests run with TZ=Europe/Berlin: clocks go back on 2026-10-25 (25 h day)
// and forward on 2027-03-28 (23 h day).
describe('wall-clock grid positions', () => {
  it('keeps events on their hour line when the day has 25 hours', () => {
    const day = new Date(2026, 9, 25);
    expect(wallMinutes(new Date(2026, 9, 25, 10, 0), day)).toBe(600);
    expect(wallMinutes(new Date(2026, 9, 25, 23, 15), day)).toBe(23 * 60 + 15);
    expect(wallMinutes(new Date(2026, 9, 26, 0, 30), day)).toBe(1470);
    expect(wallMinutes(new Date(2026, 9, 24, 23, 0), day)).toBe(-60);
  });

  it('keeps events on their hour line when the day has 23 hours', () => {
    const day = new Date(2027, 2, 28);
    expect(wallMinutes(new Date(2027, 2, 28, 10, 0), day)).toBe(600);
    expect(wallMinutes(new Date(2027, 2, 29, 0, 0), day)).toBe(1440);
  });

  it('turns a grid position back into the same wall-clock time', () => {
    for (const day of [new Date(2026, 9, 25), new Date(2027, 2, 28), new Date(2026, 5, 1)]) {
      const at = setMinutesOfDay(day, 600);
      expect([at.getDate(), at.getHours(), at.getMinutes()]).toEqual([day.getDate(), 10, 0]);
      expect(wallMinutes(at, day)).toBe(600);
    }
    const next = setMinutesOfDay(new Date(2026, 9, 25), 1440);
    expect([next.getDate(), next.getHours()]).toEqual([26, 0]);
  });
});

describe('periods of the views', () => {
  it('shows a whole week in the week view, on every screen', () => {
    const range = viewRange('week', new Date(2026, 9, 16), 1);
    expect([range.start, range.end]).toEqual([new Date(2026, 9, 12), new Date(2026, 9, 19)]);
    expect(stepDate('week', new Date(2026, 9, 16), 1)).toEqual(new Date(2026, 9, 23));
  });

  it('shows the number of days chosen in the "N days" view', () => {
    const range = viewRange('days', new Date(2026, 9, 16), 1, 3);
    expect([range.start, range.end]).toEqual([new Date(2026, 9, 16), new Date(2026, 9, 19)]);
    expect(stepDate('days', new Date(2026, 9, 16), -1, 3)).toEqual(new Date(2026, 9, 13));
  });

  it('falls back to week view when given an unknown persisted view', () => {
    const range = viewRange('invalid' as never, new Date(2026, 9, 16), 1);
    expect([range.start, range.end]).toEqual([new Date(2026, 9, 12), new Date(2026, 9, 19)]);
    expect(stepDate('invalid' as never, new Date(2026, 9, 16), 1)).toEqual(new Date(2026, 9, 23));
  });
});
