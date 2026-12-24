// Dates left out of a series and dates added to it (EXDATE, RDATE), however they are written.
import { describe, expect, it } from 'vitest';
import { expandEvent } from './events';
import { parseObject } from './parse';

const days = (...lines: string[]) => {
  const data = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:test', 'BEGIN:VEVENT', 'UID:u', 'SUMMARY:Swimming', ...lines, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  const obj = parseObject({ url: 'https://x.test/cal/s.ics', etag: '"1"', calendarId: 'cal', data })!;
  return expandEvent(obj, new Date(2026, 0, 1), new Date(2026, 3, 1)).map((o) => `${o.start.getMonth() + 1}/${o.start.getDate()}`);
};
const WEEKLY = ['DTSTART;TZID=Europe/Berlin:20260105T090000', 'DTEND;TZID=Europe/Berlin:20260105T100000', 'RRULE:FREQ=WEEKLY;COUNT=5'];

describe('a date taken out of a series', () => {
  it('stays out behind one the series has no date for (the rule was changed since)', () => {
    expect(days(...WEEKLY, 'EXDATE;TZID=Europe/Berlin:20260106T090000,20260107T090000,20260112T090000,20260119T090000')).toEqual(['1/5', '1/26', '2/2']);
  });

  it('stays out behind one written twice', () => {
    expect(days(...WEEKLY, 'EXDATE;TZID=Europe/Berlin:20260112T090000', 'EXDATE;TZID=Europe/Berlin:20260112T090000', 'EXDATE:20260119T080000Z')).toEqual(['1/5', '1/26', '2/2']);
    expect(days('DTSTART;VALUE=DATE:20260105', 'RRULE:FREQ=WEEKLY;COUNT=5', 'EXDATE;VALUE=DATE:20260106,20260112,20260112,20260119')).toEqual(['1/5', '1/26', '2/2']);
  });

  it('is left out where it is written as a day', () => {
    expect(days(...WEEKLY, 'EXDATE;VALUE=DATE:20260107,20260112,20260119')).toEqual(['1/5', '1/26', '2/2']);
  });
});

it('a date that both the rule and RDATE give is shown once', () => {
  expect(days(...WEEKLY, 'RDATE;TZID=Europe/Berlin:20260112T090000,20260114T090000')).toEqual(['1/5', '1/12', '1/14', '1/19', '1/26', '2/2']);
});

it('an extra date written as a period is shown, as long as the others', () => {
  expect(days(...WEEKLY, 'RDATE;VALUE=PERIOD:20260107T080000Z/PT2H,20260109T080000Z/20260109T110000Z')).toEqual(['1/5', '1/7', '1/9', '1/12', '1/19', '1/26', '2/2']);
});

it('a series made of extra dates begins on its own first date', () => {
  expect(days(...WEEKLY.slice(0, 2), 'RDATE;TZID=Europe/Berlin:20260107T090000,20260114T090000')).toEqual(['1/5', '1/7', '1/14']);
  expect(days(...WEEKLY.slice(0, 2), 'RDATE;TZID=Europe/Berlin:20260105T090000,20260114T090000')).toEqual(['1/5', '1/14']);
  expect(days(...WEEKLY.slice(0, 2), 'RDATE;TZID=Europe/Berlin:20260114T090000', 'EXDATE;TZID=Europe/Berlin:20260105T090000')).toEqual(['1/14']);
});
