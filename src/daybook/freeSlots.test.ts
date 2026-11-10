import { describe, expect, it } from 'vitest';
import type { Occurrence } from '@/lib/ical/types';
import { busyFrom, freeSlots, workingHours, type BusyBlock } from './freeSlots';

// Tests run in Europe/Warsaw (vite.config.ts); times are local wall-clock.
const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m); // November 2026
const busy = (d: number, h1: number, m1: number, h2: number, m2: number): BusyBlock => ({ start: at(d, h1, m1), end: at(d, h2, m2) });
const labels = (slots: { start: Date; end: Date }[]) => slots.map((s) => `${s.start.getDate()} ${s.start.getHours()}:${String(s.start.getMinutes()).padStart(2, '0')}-${s.end.getHours()}:${String(s.end.getMinutes()).padStart(2, '0')}`);
const base = { minutes: 60, dayStartHour: 9, dayEndHour: 17 };

describe('freeSlots', () => {
  it('offers the start of working hours tomorrow, and spreads slots in a long free gap', () => {
    const slots = freeSlots({ ...base, now: at(9, 7, 0), busy: [] });
    // Four slots, at most two to a gap: two today (9:00 and 11:00, an hour after the first ends), two tomorrow.
    expect(labels(slots)).toEqual(['9 9:00-10:00', '9 11:00-12:00', '10 9:00-10:00', '10 11:00-12:00']);
  });

  it('works around events and merges overlapping ones', () => {
    const slots = freeSlots({ ...base, now: at(9, 8, 0), busy: [busy(9, 9, 0, 10, 30), busy(9, 10, 0, 12, 0), busy(9, 12, 0, 12, 30), busy(10, 9, 0, 16, 30)] });
    // Today: 12:30 on (the 9:00-12:30 block is one); tomorrow only 16:30-17:00, too short for an hour.
    expect(labels(slots)).toEqual(['9 12:30-13:30', '9 14:30-15:30']);
  });

  it('lets a slot touch the event before and after it', () => {
    const slots = freeSlots({ ...base, minutes: 30, now: at(9, 8, 0), days: 1, perGap: 1, busy: [busy(9, 9, 0, 10, 0), busy(9, 10, 30, 17, 0)] });
    expect(labels(slots)).toEqual(['9 10:00-10:30']);
  });

  it('starts today at the next quarter hour when now is in the middle of a gap', () => {
    const slots = freeSlots({ ...base, minutes: 30, now: at(9, 13, 7), days: 1, perGap: 1, busy: [busy(9, 9, 0, 11, 0), busy(9, 16, 0, 17, 0)] });
    expect(labels(slots)).toEqual(['9 13:15-13:45']);
    // Exactly on a quarter hour is allowed.
    expect(labels(freeSlots({ ...base, minutes: 30, now: at(9, 13, 15), days: 1, perGap: 1, busy: [] }))).toEqual(['9 13:15-13:45']);
  });

  it('offers nothing from today when working hours are over, and starts tomorrow', () => {
    const slots = freeSlots({ ...base, now: at(9, 17, 0), busy: [], limit: 1 });
    expect(labels(slots)).toEqual(['10 9:00-10:00']);
    expect(labels(freeSlots({ ...base, now: at(9, 16, 30), busy: [], limit: 1 }))).toEqual(['10 9:00-10:00']);
  });

  it('offers nothing when there is nothing free', () => {
    expect(freeSlots({ ...base, now: at(9, 8, 0), busy: [busy(9, 0, 0, 23, 59), busy(10, 8, 0, 18, 0)] })).toEqual([]);
    // Gaps shorter than the slot do not count.
    expect(freeSlots({ ...base, now: at(9, 8, 0), days: 1, busy: [busy(9, 9, 30, 10, 30), busy(9, 11, 0, 17, 0)] })).toEqual([]);
    // Neither does a slot that would run past the end of the day.
    expect(freeSlots({ ...base, minutes: 60, now: at(9, 16, 15), days: 1, busy: [] })).toEqual([]);
  });

  it('never returns more than the limit, and honours days', () => {
    expect(freeSlots({ ...base, now: at(9, 7, 0), busy: [], limit: 3 })).toHaveLength(3);
    expect(freeSlots({ ...base, now: at(9, 7, 0), busy: [], days: 1, perGap: 1 })).toHaveLength(1);
    expect(freeSlots({ ...base, now: at(9, 7, 0), busy: [], days: 3, perGap: 1, limit: 10 }).map((s) => s.start.getDate())).toEqual([9, 10, 11]);
  });

  it('ignores blocks of no length and damaged ones', () => {
    const slots = freeSlots({ ...base, now: at(9, 8, 0), days: 1, perGap: 1, busy: [busy(9, 9, 0, 9, 0), { start: new Date(NaN), end: at(9, 12) }, busy(9, 10, 0, 9, 0)] });
    expect(labels(slots)).toEqual(['9 9:00-10:00']);
  });

  it('keeps working hours and real lengths on a day when the clocks change', () => {
    // Europe/Warsaw springs forward on 28 March 2027: 02:00 does not exist, so 1:00-5:00 is three hours.
    const day = (h: number, m = 0) => new Date(2027, 2, 28, h, m);
    const slots = freeSlots({ now: new Date(2027, 2, 27, 20, 0), minutes: 60, dayStartHour: 1, dayEndHour: 5, days: 2, perGap: 3, limit: 10, busy: [] });
    const onTheDay = slots.filter((s) => s.start.getDate() === 28);
    expect(onTheDay.length).toBeGreaterThan(0);
    for (const s of slots) expect(s.end.getTime() - s.start.getTime()).toBe(3600_000);
    expect(onTheDay[0].start).toEqual(day(1));
    // Nothing starts before 1:00 or ends after 5:00 by the wall clock.
    for (const s of onTheDay) {
      expect(s.start.getTime()).toBeGreaterThanOrEqual(day(1).getTime());
      expect(s.end.getTime()).toBeLessThanOrEqual(day(5).getTime());
    }
    // The 28th is 4 wall-clock hours but 3 real ones, so an hour from 1:00 (which ends at 3:00 by the wall) fits, and one from 4:00; a third does not.
    expect(onTheDay).toHaveLength(2);
  });

  it('handles a day that is a full 24 hours long in the window (end hour 24)', () => {
    const slots = freeSlots({ now: at(9, 22, 0), minutes: 60, dayStartHour: 0, dayEndHour: 24, days: 1, perGap: 1, busy: [] });
    expect(labels(slots)).toEqual(['9 22:00-23:00']);
  });
});

describe('workingHours', () => {
  it('keeps the hours sensible', () => {
    expect(workingHours(7, 18)).toEqual({ start: 7, end: 18 });
    expect(workingHours(9, 9)).toEqual({ start: 9, end: 10 });
    expect(workingHours(20, 6)).toEqual({ start: 20, end: 21 });
    expect(workingHours(23, 5)).toEqual({ start: 23, end: 24 });
    expect(workingHours(-3, 99)).toEqual({ start: 0, end: 24 });
    expect(workingHours(NaN, NaN)).toEqual({ start: 7, end: 18 });
  });
});

describe('busyFrom', () => {
  const occ = (over: Partial<Occurrence>): Occurrence =>
    ({ key: 'k', objectUrl: 'u', calendarId: 'c', uid: 'x', title: 'T', location: '', description: '', start: at(9, 10), end: at(9, 11), allDay: false, busy: true, isRecurring: false, isException: false, alarms: [], floating: false, ...over }) as Occurrence;

  it('counts timed events and leaves out all-day, free, cancelled and declined ones', () => {
    const blocks = busyFrom([occ({}), occ({ allDay: true }), occ({ busy: false }), occ({ status: 'CANCELLED' }), occ({ selfStatus: 'DECLINED' }), occ({ selfStatus: 'TENTATIVE', start: at(9, 12), end: at(9, 13) })]);
    expect(blocks).toEqual([
      { start: at(9, 10), end: at(9, 11) },
      { start: at(9, 12), end: at(9, 13) },
    ]);
  });

  it('does not let an all-day event block the day', () => {
    const slots = freeSlots({ ...base, now: at(9, 8, 0), days: 1, perGap: 1, busy: busyFrom([occ({ allDay: true, start: at(9, 0), end: at(10, 0) })]) });
    expect(labels(slots)).toEqual(['9 9:00-10:00']);
  });
});
