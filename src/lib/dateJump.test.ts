import { describe, expect, it } from 'vitest';
import { parseDateOnly } from '@/daybook/quickEvent';
import { parseJumpDate } from './dateJump';

// Wednesday, November 4th 2026, 10:15 in the morning.
const NOW = new Date(2026, 10, 4, 10, 15);
const day = (y: number, m: number, d: number) => new Date(y, m, d);
const jump = (s: string) => parseJumpDate(s, NOW);

describe('parseJumpDate', () => {
  it('reads month and day, rolling a past date to next year', () => {
    expect(jump('dec 12')).toEqual(day(2026, 11, 12));
    expect(jump('December 12')).toEqual(day(2026, 11, 12));
    expect(jump('12 dec')).toEqual(day(2026, 11, 12));
    expect(jump('jan 5')).toEqual(day(2027, 0, 5));
    expect(jump('feb 30')).toBeNull();
  });

  it('reads weekdays, with or without "next"', () => {
    expect(jump('fri')).toEqual(day(2026, 10, 6));
    expect(jump('next fri')).toEqual(day(2026, 10, 6));
    expect(jump('wed')).toEqual(day(2026, 10, 11));
  });

  it('reads US numeric dates, with a short or long year, and ISO dates', () => {
    expect(jump('3/14/27')).toEqual(day(2027, 2, 14));
    expect(jump('3/14/2027')).toEqual(day(2027, 2, 14));
    expect(jump('11/12')).toEqual(day(2026, 10, 12));
    expect(jump('2027-03-14')).toEqual(day(2027, 2, 14));
    expect(jump('2027-02-30')).toBeNull();
  });

  it('reads relative words', () => {
    expect(jump('today')).toEqual(day(2026, 10, 4));
    expect(jump('tomorrow')).toEqual(day(2026, 10, 5));
    expect(jump('in 2 weeks')).toEqual(day(2026, 10, 18));
    expect(jump('next week')).toEqual(day(2026, 10, 9));
  });

  it('reads a month and year as the first of that month', () => {
    expect(jump('dec 2027')).toEqual(day(2027, 11, 1));
    expect(jump('March 2028')).toEqual(day(2028, 2, 1));
    expect(jump('foo 2028')).toBeNull();
  });

  it('takes "go to" in front, with a time ignored by the day', () => {
    expect(jump('go to dec 12')).toEqual(day(2026, 11, 12));
    expect(jump('dec 12 3pm')).toEqual(day(2026, 11, 12));
  });

  it('refuses what is not a date: empty, a time alone, other words', () => {
    expect(jump('')).toBeNull();
    expect(jump('   ')).toBeNull();
    expect(jump('3pm')).toBeNull();
    expect(jump('lunch with Ola')).toBeNull();
    expect(jump('lunch dec 12')).toBeNull();
    expect(jump('13/45')).toBeNull();
  });

  it('shares quick add reading, minus anything that is not a date', () => {
    expect(parseDateOnly('nov 20', NOW)).toEqual(day(2026, 10, 20));
    expect(parseDateOnly('Dentist nov 20', NOW)).toBeNull();
  });
});
