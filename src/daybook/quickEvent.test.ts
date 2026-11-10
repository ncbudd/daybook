import { describe, expect, it } from 'vitest';
import { parseQuickEvent } from './quickEvent';

// Wednesday, November 4th 2026, 10:15 in the morning.
const NOW = new Date(2026, 10, 4, 10, 15);
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo, d, h, mi);
const p = (s: string) => parseQuickEvent(s, NOW);

describe('quick event', () => {
  it('reads a weekday, a time and a place', () => {
    expect(p('Lunch with Ola fri 12:30 at Panera')).toEqual({ title: 'Lunch with Ola', start: at(2026, 10, 6, 12, 30), end: at(2026, 10, 6, 13, 30), allDay: false, location: 'Panera', understood: true });
  });

  it('reads a range with am/pm on the end only, and an @ place', () => {
    const e = p('Dentist tomorrow 3-4:15pm @ 2100 Henderson Mill Rd');
    expect(e.title).toBe('Dentist');
    expect(e.start).toEqual(at(2026, 10, 5, 15, 0));
    expect(e.end).toEqual(at(2026, 10, 5, 16, 15));
    expect(e.location).toBe('2100 Henderson Mill Rd');
  });

  it('makes all-day events from dates without a time, and date ranges', () => {
    expect(p('Trip to Florida nov 20-23')).toMatchObject({ title: 'Trip to Florida', start: at(2026, 10, 20), end: at(2026, 10, 24), allDay: true });
    expect(p('Mom birthday dec 3')).toMatchObject({ title: 'Mom birthday', start: at(2026, 11, 3), end: at(2026, 11, 4), allDay: true });
  });

  it('reads US dates month first, and rolls a past date to next year', () => {
    expect(p('Haircut 11/12 2pm').start).toEqual(at(2026, 10, 12, 14, 0));
    expect(p('Taxes 4/15').start).toEqual(at(2027, 3, 15));
    expect(p('Party 12 dec').start).toEqual(at(2026, 11, 12));
  });

  it('reads lengths and guesses business hours for bare hours', () => {
    expect(p('Standup 9am for 15m')).toMatchObject({ start: at(2026, 10, 5, 9, 0), end: at(2026, 10, 5, 9, 15) });
    expect(p('Call Bob at 3')).toMatchObject({ title: 'Call Bob', start: at(2026, 10, 4, 15, 0) });
    expect(p('Gym 18:30 for 1.5h').end).toEqual(at(2026, 10, 4, 20, 0));
    expect(p('Lunch noon').start).toEqual(at(2026, 10, 4, 12, 0));
  });

  it('takes a time that has passed today as tomorrow', () => {
    expect(p('Breakfast 8am').start).toEqual(at(2026, 10, 5, 8, 0));
  });

  it('keeps a title with no date or time, starting at the next hour', () => {
    const e = p('Think about the garden');
    expect(e).toMatchObject({ title: 'Think about the garden', understood: false, allDay: false, start: at(2026, 10, 4, 11, 0), end: at(2026, 10, 4, 12, 0) });
  });

  it('does not take numbers in a title for times', () => {
    expect(p('Read chapter 12 tomorrow').title).toBe('Read chapter 12');
    expect(p('Read chapter 12 tomorrow').allDay).toBe(true);
  });

  it('same weekday as today means next week', () => {
    expect(p('Team sync wed 2pm').start).toEqual(at(2026, 10, 11, 14, 0));
  });

  it('keeps a start before noon when the end is after it', () => {
    expect(p('Lunch tomorrow 11-1pm')).toMatchObject({ start: at(2026, 10, 5, 11, 0), end: at(2026, 10, 5, 13, 0) });
    expect(p('Meeting tomorrow 11-12pm')).toMatchObject({ start: at(2026, 10, 5, 11, 0), end: at(2026, 10, 5, 12, 0) });
    expect(p('Call tomorrow 11:30-1pm').start).toEqual(at(2026, 10, 5, 11, 30));
    expect(p('Call tomorrow 3-4pm').start).toEqual(at(2026, 10, 5, 15, 0));
  });

  it('ends an overnight range at its time the next day', () => {
    expect(p('Party fri 10pm-1am')).toMatchObject({ start: at(2026, 10, 6, 22, 0), end: at(2026, 10, 7, 1, 0) });
  });

  it('reads a bare hour tonight as the evening', () => {
    expect(p('Dinner tonight at 8').start).toEqual(at(2026, 10, 4, 20, 0));
    expect(p('Dinner at 8 tonight').start).toEqual(at(2026, 10, 4, 20, 0));
  });

  it('reads lines it got wrong before (audit BUG-10)', () => {
    // "@" before a time is the time, not a place.
    expect(p('Meeting @ 3pm')).toMatchObject({ title: 'Meeting', start: at(2026, 10, 4, 15), end: at(2026, 10, 4, 16), location: '' });
    expect(p('Call @ 4:30')).toMatchObject({ title: 'Call', start: at(2026, 10, 4, 16, 30), location: '' });
    // A word that starts like a month is not one.
    expect(p('Decorate 3 rooms')).toMatchObject({ title: 'Decorate 3 rooms', understood: false });
    expect(p('Mark 12 essays')).toMatchObject({ title: 'Mark 12 essays', understood: false });
    expect(p('Dinner december 3')).toMatchObject({ title: 'Dinner', start: at(2026, 11, 3), allDay: true });
    expect(p('Party sept 5')).toMatchObject({ title: 'Party', start: at(2027, 8, 5), allDay: true });
    // A bare hour ending the line after a day.
    expect(p('Brunch sunday 11')).toMatchObject({ title: 'Brunch', start: at(2026, 10, 8, 11), allDay: false });
    expect(p('Party next friday 8')).toMatchObject({ title: 'Party', start: at(2026, 10, 6, 8), allDay: false });
    expect(p('Dinner tonight 8')).toMatchObject({ title: 'Dinner', start: at(2026, 10, 4, 20) });
    expect(p('Call tomorrow 3:30')).toMatchObject({ title: 'Call', start: at(2026, 10, 5, 15, 30) });
    // ...but not a number that goes on into the title.
    expect(p('Meet sunday 3 friends')).toMatchObject({ title: 'Meet 3 friends', start: at(2026, 10, 8), allDay: true });
    // "-12" after an evening start is midnight.
    expect(p('Dinner 8pm-12')).toMatchObject({ start: at(2026, 10, 4, 20), end: at(2026, 10, 5, 0) });
    // A range across months, and across the year.
    expect(p('Trip dec 30-jan 2')).toMatchObject({ title: 'Trip', start: at(2026, 11, 30), end: at(2027, 0, 3), allDay: true });
    expect(p('Trip nov 28-dec 2')).toMatchObject({ start: at(2026, 10, 28), end: at(2026, 11, 3), allDay: true });
  });

  it('does not roll impossible dates into the next month', () => {
    expect(p('Party feb 30').understood).toBe(false);
    expect(p('Meet 2/30').understood).toBe(false);
    expect(p('Leap feb 29').start.getDate()).toBe(29);
  });
});
