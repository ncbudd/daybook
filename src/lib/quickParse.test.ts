import { describe, expect, it } from 'vitest';
import { quickParse } from './quickParse';

const now = new Date(2026, 9, 12, 10); // Monday 12 Oct 2026

describe('quickParse', () => {
  it('parses relative days in English', () => {
    expect(quickParse('Call Anna tomorrow', now)).toEqual({ title: 'Call Anna', due: new Date(2026, 9, 13), priority: undefined });
    expect(quickParse('Report tomorrow', now).due).toEqual(new Date(2026, 9, 13));
    expect(quickParse('Shopping today', now).due).toEqual(new Date(2026, 9, 12));
    expect(quickParse('Dentist in 3 days', now).due).toEqual(new Date(2026, 9, 15));
    expect(quickParse('Bills in 10 days', now).due).toEqual(new Date(2026, 9, 22));
  });

  it('parses weekdays as the next occurrence', () => {
    expect(quickParse('Pay rent fri', now).due).toEqual(new Date(2026, 9, 16));
    expect(quickParse('Meeting on friday', now).due).toEqual(new Date(2026, 9, 16));
    expect(quickParse('Gym monday', now).due).toEqual(new Date(2026, 9, 19));
    expect(quickParse('Plan next week', now).due).toEqual(new Date(2026, 9, 19));
  });

  it('parses numeric dates and rolls past dates into next year', () => {
    expect(quickParse('Dentist 24.10', now).due).toEqual(new Date(2026, 9, 24));
    expect(quickParse('Taxes 2026-12-01', now).due).toEqual(new Date(2026, 11, 1));
    expect(quickParse('Birthday 3.02', now).due).toEqual(new Date(2027, 1, 3));
  });

  it('parses leading dates and priorities', () => {
    expect(quickParse('tomorrow buy milk !!', now)).toEqual({ title: 'buy milk', due: new Date(2026, 9, 13), priority: 1 });
    expect(quickParse('Read book !', now)).toEqual({ title: 'Read book', priority: 5 });
  });

  it('leaves plain titles alone', () => {
    expect(quickParse('Monday report', now).title).toBe('report');
    expect(quickParse('Water plants', now)).toEqual({ title: 'Water plants', priority: undefined });
    expect(quickParse('tomorrow', now)).toEqual({ title: 'tomorrow', priority: undefined });
  });
});

describe('a time after the date, and numbers that are no date (audit 2026-12-21)', () => {
  it('reads the time with the date', () => {
    expect(quickParse('Call Anna 2026-12-25 3pm', now)).toEqual({ title: 'Call Anna', due: new Date(2026, 11, 25, 15), timed: true, priority: undefined });
    expect(quickParse('Pay rent fri at 15:30 !!', now)).toEqual({ title: 'Pay rent', due: new Date(2026, 9, 16, 15, 30), timed: true, priority: 1 });
    expect(quickParse('Gym tomorrow 12 am', now).due).toEqual(new Date(2026, 9, 13));
    // No day, or a bare number: it stays in the title.
    expect(quickParse('Call Anna 3pm', now)).toEqual({ title: 'Call Anna 3pm', priority: undefined });
    expect(quickParse('Buy tomorrow 3', now).due).toBeUndefined();
  });

  it('leaves version numbers alone', () => {
    expect(quickParse('Update app to 2.1', now)).toEqual({ title: 'Update app to 2.1', priority: undefined });
    expect(quickParse('Install 26.1', now).due).toBeUndefined();
    expect(quickParse('Dentist 5.3.2027', now).due).toEqual(new Date(2027, 2, 5));
  });
});

describe('dates that do not exist (audit BUG-11)', () => {
  it('keeps an impossible date in the title instead of rolling it over', () => {
    expect(quickParse('Pay rent 30.02', now)).toEqual({ title: 'Pay rent 30.02', priority: undefined });
    expect(quickParse('Pay rent 31.04.2027', now)).toEqual({ title: 'Pay rent 31.04.2027', priority: undefined });
    expect(quickParse('Taxes 2027-02-29', now)).toEqual({ title: 'Taxes 2027-02-29', priority: undefined });
    // 29 February without a year: the next one there is.
    expect(quickParse('Leap day 29.02', now).due).toEqual(new Date(2028, 1, 29));
  });

  it('leaves words that look like abbreviations in other languages in the title', () => {
    expect(quickParse('Buy pt', now)).toEqual({ title: 'Buy pt', priority: undefined });
    expect(quickParse('Sob story', now).due).toBeUndefined();
  });
});

describe('Daybook: dates with a slash follow the device', () => {
  it('knows who writes month first', async () => {
    const { writesMonthFirst } = await import('./quickParse');
    expect(writesMonthFirst('en-US')).toBe(true);
    expect(writesMonthFirst('en-GB')).toBe(false);
    expect(writesMonthFirst('de-DE')).toBe(false);
  });
});

describe('words that are also names in JavaScript', () => {
  it('stay in the title', () => {
    for (const word of ['constructor', 'toString', 'valueOf']) {
      expect(quickParse(`Fix the ${word}`, now).title).toBe(`Fix the ${word}`);
      expect(quickParse(`Fix the ${word}`, now).due).toBeUndefined();
      expect(quickParse(`Fix in 3 ${word}`, now).due).toBeUndefined();
    }
  });
});

describe('reminders of a task (!10m, !1h), as in quick add for events', () => {
  it('counts them from the due time and leaves the rest of the line to be read', () => {
    expect(quickParse('Bins out today 9:38pm !10m', now)).toEqual({ title: 'Bins out', due: new Date(2026, 9, 12, 21, 38), timed: true, priority: undefined, alarms: [10] });
    expect(quickParse('Call Alex fri 3pm !1h !1d', now)).toMatchObject({ title: 'Call Alex', due: new Date(2026, 9, 16, 15), alarms: [60, 1440] });
    expect(quickParse('Call Alex !15 min tomorrow at 9am', now)).toMatchObject({ title: 'Call Alex', due: new Date(2026, 9, 13, 9), alarms: [15] });
  });

  it('leaves "!", "!!" and "!!!" the priority, before or after them', () => {
    expect(quickParse('Pay rent fri 3pm !1h !!', now)).toMatchObject({ title: 'Pay rent', timed: true, priority: 1, alarms: [60] });
    expect(quickParse('Pay rent fri 3pm ! !1h', now)).toMatchObject({ title: 'Pay rent', timed: true, priority: 5, alarms: [60] });
    expect(quickParse('Pay rent fri 3pm !!!', now)).toEqual({ title: 'Pay rent', due: new Date(2026, 9, 16, 15), timed: true, priority: 1 });
  });

  it('counts from the start of the day without a time, as the task editor does', () => {
    expect(quickParse('Pay rent fri !1d', now)).toEqual({ title: 'Pay rent', due: new Date(2026, 9, 16), priority: undefined, alarms: [1440] });
  });

  it('stays in the title where there is nothing left to remind of: no day, or a moment that is past', () => {
    expect(quickParse('Buy !10m rope', now)).toEqual({ title: 'Buy !10m rope', priority: undefined });
    expect(quickParse('Buy rope !10m !!', now)).toEqual({ title: 'Buy rope !10m', priority: 1 });
    expect(quickParse('Bins out today !1h', now)).toEqual({ title: 'Bins out !1h', due: new Date(2026, 9, 12), priority: undefined });
    expect(quickParse('Bins out tomorrow !1h !1w', now)).toEqual({ title: 'Bins out !1w', due: new Date(2026, 9, 13), priority: undefined, alarms: [60] });
  });

  it('leaves what is no reminder alone', () => {
    expect(quickParse('Beat level !9999 tomorrow', now)).toEqual({ title: 'Beat level !9999', due: new Date(2026, 9, 13), priority: undefined });
    expect(quickParse('Say hi!10m tomorrow', now).title).toBe('Say hi!10m');
  });
});
