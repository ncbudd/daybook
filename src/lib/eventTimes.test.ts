import { describe, expect, it } from 'vitest';
import { isRangeInvalid, parseTime, shownEnd, withAllDay, withEndDate, withEndTime, withStartDate, withStartTime } from './eventTimes';

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const stamp = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()];

describe('event form times', () => {
  const timed = { start: at(2026, 10, 13, 10), end: at(2026, 10, 13, 10, 30), allDay: false, timezone: 'Europe/Berlin' };
  const allDay = { start: at(2026, 10, 13), end: at(2026, 10, 15), allDay: true, timezone: 'floating' };

  it('keeps the duration when the start moves', () => {
    const moved = withStartDate(timed, at(2026, 11, 2));
    expect(stamp(moved.start!)).toEqual([2026, 11, 2, 10, 0]);
    expect(stamp(moved.end!)).toEqual([2026, 11, 2, 10, 30]);
    const later = withStartTime(timed, 14 * 60 + 15);
    expect(stamp(later.start!)).toEqual([2026, 10, 13, 14, 15]);
    expect(stamp(later.end!)).toEqual([2026, 10, 13, 14, 45]);
  });

  it('keeps the number of days of an all-day event, also across a clock change', () => {
    // Clocks go back on 25 October 2026 (tests run in Europe/Berlin).
    const moved = withStartDate(allDay, at(2026, 10, 24));
    expect(stamp(moved.start!)).toEqual([2026, 10, 24, 0, 0]);
    expect(stamp(moved.end!)).toEqual([2026, 10, 26, 0, 0]);
  });

  it('shows all-day ends inclusively and stores them exclusively', () => {
    expect(stamp(shownEnd(allDay))).toEqual([2026, 10, 14, 0, 0]);
    expect(stamp(withEndDate(allDay, at(2026, 10, 20)).end!)).toEqual([2026, 10, 21, 0, 0]);
    expect(shownEnd(timed)).toBe(timed.end);
  });

  it('changes the end without touching the start', () => {
    expect(stamp(withEndDate(timed, at(2026, 10, 14)).end!)).toEqual([2026, 10, 14, 10, 30]);
    expect(stamp(withEndTime(timed, 12 * 60).end!)).toEqual([2026, 10, 13, 12, 0]);
    expect(withEndTime(timed, 720).start).toBeUndefined();
  });

  it('keeps a one-day event on its day when the start moves late in the evening, so a typed end stays on that day (N1)', () => {
    // From 11:30 PM typed into a new event of 30 minutes (from 9:00 PM): the end must not roll to the next day.
    const evening = { start: at(2026, 11, 11, 21), end: at(2026, 11, 11, 21, 30), allDay: false, timezone: 'America/New_York' };
    const late = withStartTime(evening, 23 * 60 + 30);
    expect(stamp(late.start!)).toEqual([2026, 11, 11, 23, 30]);
    expect(stamp(late.end!)).toEqual([2026, 11, 11, 23, 59]);
    // Then To 11:45 PM: same day, 15 minutes.
    const typed = withEndTime({ ...evening, ...late }, 23 * 60 + 45);
    expect(stamp(typed.end!)).toEqual([2026, 11, 11, 23, 45]);
    expect(isRangeInvalid({ ...evening, ...late, ...typed })).toBe(false);
    // The same, with start 11:30 PM already and To typed directly.
    const direct = { start: at(2026, 11, 11, 23, 30), end: at(2026, 11, 11, 23, 59), allDay: false, timezone: 'America/New_York' };
    expect(stamp(withEndTime(direct, 23 * 60 + 45).end!)).toEqual([2026, 11, 11, 23, 45]);
  });

  it('lets an event that already spans midnight keep its length when the start moves', () => {
    const overnight = { start: at(2026, 11, 11, 22), end: at(2026, 11, 12, 1), allDay: false, timezone: 'America/New_York' };
    const moved = withStartTime(overnight, 23 * 60);
    expect(stamp(moved.end!)).toEqual([2026, 11, 12, 2, 0]);
  });

  it('takes an end typed earlier than the start for the next day, and a later one back to the first', () => {
    const evening = { start: at(2026, 11, 11, 22), end: at(2026, 11, 11, 23), allDay: false, timezone: 'America/New_York' };
    const night = withEndTime(evening, 60);
    expect(stamp(night.end!)).toEqual([2026, 11, 12, 1, 0]);
    expect(stamp(withEndTime({ ...evening, ...night }, 23 * 60 + 30).end!)).toEqual([2026, 11, 11, 23, 30]);
    expect(stamp(withEndTime({ ...evening, ...night }, 2 * 60).end!)).toEqual([2026, 11, 12, 2, 0]);
    // An event of two days keeps its last day.
    const trip = { ...evening, start: at(2026, 11, 11, 9), end: at(2026, 11, 12, 17) };
    expect(stamp(withEndTime(trip, 18 * 60).end!)).toEqual([2026, 11, 12, 18, 0]);
  });

  it('does not make a day-long event of one moved to the morning, end first', () => {
    const afternoon = { start: at(2026, 11, 5, 14), end: at(2026, 11, 5, 15), allDay: false, timezone: 'America/New_York' };
    const ended = { ...afternoon, ...withEndTime(afternoon, 10 * 60) };
    expect(stamp(ended.end)).toEqual([2026, 11, 5, 10, 0]);
    expect(isRangeInvalid(ended)).toBe(true);
    const moved = { ...ended, ...withStartTime(ended, 9 * 60) };
    expect([stamp(moved.start), stamp(moved.end)]).toEqual([[2026, 11, 5, 9, 0], [2026, 11, 5, 10, 0]]);
    // A start still after that end moves it along, and the form goes on saying so.
    expect(isRangeInvalid({ ...ended, ...withStartTime(ended, 12 * 60) })).toBe(true);
  });

  it('flags an end before the start', () => {
    expect(isRangeInvalid(timed)).toBe(false);
    expect(isRangeInvalid({ ...timed, ...withEndDate(timed, at(2026, 10, 12)) })).toBe(true);
    expect(isRangeInvalid({ ...timed, end: timed.start })).toBe(false); // a zero-length event is fine
    expect(isRangeInvalid({ ...allDay, end: allDay.start })).toBe(true);
  });

  it('gives an event unticked from all-day the times it had, on the days it has now', () => {
    const night = { start: at(2026, 10, 13, 22), end: at(2026, 10, 14, 1), allDay: false, busy: true, timezone: 'Europe/Berlin' };
    const now = at(2026, 10, 1, 9);
    for (const was of [{ ...timed, busy: false }, night]) {
      const whole = { ...was, ...withAllDay(was, true, 45) };
      expect(withAllDay(whole, false, 45, now, was)).toMatchObject({ start: was.start, end: was.end, busy: was.busy });
      const moved = { ...whole, ...withStartDate(whole, at(2026, 11, 2)) };
      const back = withAllDay(moved, false, 45, now, was);
      expect(stamp(back.start!).slice(0, 4)).toEqual([2026, 11, 2, was.start.getHours()]);
      expect(back.end!.getTime() - back.start!.getTime()).toBe(was.end.getTime() - was.start.getTime());
    }
    // One made a day longer meanwhile ends a day later.
    const whole = { ...timed, ...withAllDay(timed, true, 45) };
    const longer = { ...whole, ...withEndDate(whole, at(2026, 10, 14)) };
    expect(stamp(withAllDay(longer, false, 45, now, { ...timed, busy: true }).end!)).toEqual([2026, 10, 14, 10, 30]);
  });

  it('does not count the day an event ends on at midnight', () => {
    const party = { start: at(2026, 10, 13, 20), end: at(2026, 10, 14), allDay: false, timezone: 'Europe/Berlin' };
    expect(stamp(withAllDay(party, true, 45).end!)).toEqual([2026, 10, 14, 0, 0]);
  });

  it('switches between all-day and timed', () => {
    const whole = withAllDay(timed, true, 45);
    expect(stamp(whole.start!)).toEqual([2026, 10, 13, 0, 0]);
    expect(stamp(whole.end!)).toEqual([2026, 10, 14, 0, 0]);
    expect(whole.busy).toBe(false);

    const back = withAllDay(allDay, false, 45, at(2026, 10, 13, 9, 20));
    expect(stamp(back.start!)).toEqual([2026, 10, 13, 10, 0]);
    expect(stamp(back.end!)).toEqual([2026, 10, 13, 10, 45]);
    expect(back.busy).toBe(true);
    expect(back.timezone).not.toBe('floating');

    // Late in the evening the event still starts on the same day.
    expect(stamp(withAllDay(allDay, false, 30, at(2026, 10, 13, 23, 50)).start!)).toEqual([2026, 10, 13, 23, 0]);
    // Early in the morning it starts with the working day.
    expect(stamp(withAllDay(allDay, false, 30, at(2026, 10, 13, 5)).start!)).toEqual([2026, 10, 13, 8, 0]);
  });
});

describe('parseTime', () => {
  it('reads common ways of typing a time', () => {
    expect(parseTime('9')).toBe(540);
    expect(parseTime('9:30')).toBe(570);
    expect(parseTime('09.05')).toBe(545);
    expect(parseTime('930')).toBe(570);
    expect(parseTime('1230')).toBe(750);
    expect(parseTime('21:15')).toBe(1275);
    expect(parseTime(' 9 pm ')).toBe(1260);
    expect(parseTime('9:30 PM')).toBe(1290);
    expect(parseTime('12am')).toBe(0);
    expect(parseTime('12:05 a.m.')).toBe(5);
    expect(parseTime('12 pm')).toBe(720);
    expect(parseTime('0:00')).toBe(0);
  });

  it('rejects what is not a time', () => {
    for (const text of ['', 'noon', '24:00', '9:60', '13pm', '0am', '1:2', '12345', '-3']) expect(parseTime(text), text).toBeUndefined();
  });
});
