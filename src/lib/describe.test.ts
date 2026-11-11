import ICAL from 'ical.js';
import { describe, expect, it } from 'vitest';
import { makeFormatter } from '@/hooks/useFormat';
import { translate, type TFunction } from '@/i18n';
import { describeAlarm, describeAsWritten, describeRule, ordinal } from './describe';
import { readRecurrence } from './ical/recurrence';

/** How the editors and the event popover describe the recurrence of a VEVENT with `lines`. */
function described(...lines: string[]): string | undefined {
  const comp = new ICAL.Component(
    ICAL.parse(['BEGIN:VEVENT', 'UID:d', 'DTSTART:20260105T093000', ...lines, 'END:VEVENT'].join('\r\n')) as unknown as unknown[],
  );
  const { ruleAsWritten } = readRecurrence(comp);
  if (!ruleAsWritten) throw new Error('The editors show this rule');
  const t: TFunction = (key, vars) => translate('en', key, vars);
  return describeAsWritten(ruleAsWritten, new Date(2026, 0, 5, 9, 30), t, makeFormatter('en', '24h'));
}

describe('describeAsWritten', () => {
  it.each([
    ['RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', 'Monthly (on the last weekday)'],
    ['RRULE:FREQ=MONTHLY;BYDAY=SA,SU;BYSETPOS=1;COUNT=3', 'Monthly (on the first weekend day), 3 times'],
    ['RRULE:FREQ=MONTHLY;BYDAY=1MO,3WE', 'Monthly (on the first Monday, third Wednesday)'],
    ['RRULE:FREQ=MONTHLY;BYDAY=SU;BYSETPOS=-1', 'Monthly (on the last Sunday)'],
    ['RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'Yearly (in March; on the last Sunday)'],
    ['RRULE:FREQ=MONTHLY;BYMONTHDAY=-1', 'Monthly (on the last day of the month)'],
    ['RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15', 'Monthly (on day 1, 15)'],
    ['RRULE:FREQ=HOURLY;INTERVAL=6;COUNT=8', 'Every 6 hour(s), 8 times'],
    ['RRULE:FREQ=MINUTELY', 'Every minute'],
    ['RRULE:FREQ=DAILY;BYHOUR=9,17', 'Daily (at 09:30, 17:30)'],
    // Every day of them from a Monday is the "Every weekday" preset (readRecurrence).
    ['RRULE:FREQ=DAILY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR', 'Every 2 day(s) (on weekdays)'],
    ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=SU', 'Every 2 week(s) (on Mon, Sun)'],
    ['RDATE:20260302T093000,20260316T093000', 'On selected dates'],
    ['RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4\r\nRDATE:20260302T093000', 'Weekly on Mon, 4 times, plus other dates'],
  ])('%s', (rule, en) => {
    expect(described(...rule.split('\r\n'))).toBe(en);
  });

  it.each([
    ['BYWEEKNO', 'RRULE:FREQ=YEARLY;BYWEEKNO=20;BYDAY=MO'],
    ['BYYEARDAY', 'RRULE:FREQ=YEARLY;BYYEARDAY=100'],
    ['BYSETPOS over other days', 'RRULE:FREQ=MONTHLY;BYDAY=MO,WE;BYSETPOS=2'],
    ['a fifth weekday', 'RRULE:FREQ=MONTHLY;BYDAY=5FR'],
    ['every minute of one hour', 'RRULE:FREQ=MINUTELY;BYHOUR=9'],
    ['two rules', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=5', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=20'],
    ['an EXRULE', 'RRULE:FREQ=DAILY;BYHOUR=9', 'EXRULE:FREQ=WEEKLY;BYDAY=SA,SU'],
    // Friday the 13th: a list of both would read as either.
    ['a weekday that has to be a given day of the month too', 'RRULE:FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13'],
    ['the n-th weekday on a given day of the month', 'RRULE:FREQ=MONTHLY;BYDAY=1MO;BYMONTHDAY=1,2,3'],
    // The 5th of every month, not once a year.
    ['a yearly rule on a day of every month', 'RRULE:FREQ=YEARLY;BYMONTHDAY=5'],
    ['more days than a month has', `RRULE:FREQ=MONTHLY;BYMONTHDAY=${[...Array.from({ length: 31 }, (_, i) => i + 1), -2].join(',')}`],
  ])('leaves a rule with %s to "Custom repeat rule"', (_, ...lines) => {
    expect(described(...lines)).toBeUndefined();
  });
});

describe('describeRule', () => {
  it('names a weekly rule without days as weekly', () => {
    const t: TFunction = (key, vars) => translate('en', key, vars);
    expect(describeRule({ freq: 'WEEKLY', interval: 1 }, t, makeFormatter('en', '24h'))).toBe('Weekly');
  });
});

describe('describeAlarm', () => {
  const t: TFunction = (key, vars) => translate('en', key, vars);
  const fmt = makeFormatter('en', '24h');

  it('names an all-day event\'s reminder by the day and the time on it', () => {
    expect(describeAlarm(10080, true, t, fmt)).toBe('1 week before');
    expect(describeAlarm(9540, true, t, fmt)).toBe('1 week before at 09:00');
    expect(describeAlarm(19620, true, t, fmt)).toBe('2 weeks before at 09:00');
    expect(describeAlarm(2340, true, t, fmt)).toBe('2 days before at 09:00');
    expect(describeAlarm(900, true, t, fmt)).toBe('The day before at 09:00');
    expect(describeAlarm(-540, true, t, fmt)).toBe('On the day at 09:00');
    expect(describeAlarm(2880, true, t, fmt)).toBe('2 days before');
  });

  it('names a timed event\'s reminder by the largest whole unit', () => {
    expect(describeAlarm(10080, false, t, fmt)).toBe('1 week before');
    expect(describeAlarm(9540, false, t, fmt)).toBe('159 hours before');
    expect(describeAlarm(90, false, t, fmt)).toBe('90 minutes before');
  });
});

describe('the ordinal before a weekday', () => {
  const ordinalOf = (n: number) => ordinal(n, (key, vars) => translate('en', key, vars));

  it('names the first to fourth and the last, and none for a position not named', () => {
    expect([1, 2, 3, 4, -1].map(ordinalOf)).toEqual(['first', 'second', 'third', 'fourth', 'last']);
    expect(ordinalOf(5)).toBeUndefined();
  });
});
