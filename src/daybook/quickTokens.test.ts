import { describe, expect, it } from 'vitest';
import { extractQuickTokens, matchCalendar, parseQuickLine, repeatRule } from './quickTokens';
import { parseQuickEvent } from './quickEvent';

// Wednesday, November 4th 2026, 10:15 in the morning.
const NOW = new Date(2026, 10, 4, 10, 15);
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo, d, h, mi);
const CALS = [
  { id: 'a|personal', name: 'Personal' },
  { id: 'a|work', name: 'Work' },
  { id: 'a|wp', name: 'Work Projects' },
  { id: 'a|gym', name: 'Gym & Health' },
];
const line = (s: string) => parseQuickLine(s, CALS, NOW);

describe('extractQuickTokens', () => {
  it('takes #calendar out of the text', () => {
    expect(extractQuickTokens('Gym #health fri 6pm')).toMatchObject({ text: 'Gym fri 6pm', calendarQuery: 'health', alarms: [] });
    expect(extractQuickTokens('#work Standup 9am').text).toBe('Standup 9am');
  });

  it('leaves a # that is not a name (numbers, no letter first, mid-word)', () => {
    expect(extractQuickTokens('Meeting #3 tomorrow')).toMatchObject({ text: 'Meeting #3 tomorrow', calendarQuery: undefined });
    expect(extractQuickTokens('C#sharp club').calendarQuery).toBeUndefined();
  });

  it('reads reminders in minutes, hours, days and weeks, several at once', () => {
    expect(extractQuickTokens('Dentist fri 3pm !15m').alarms).toEqual([15]);
    expect(extractQuickTokens('Flight !2h !1d').alarms).toEqual([120, 1440]);
    expect(extractQuickTokens('Trip !1w').alarms).toEqual([10080]);
    expect(extractQuickTokens('Call !10 min').alarms).toEqual([10]);
    expect(extractQuickTokens('Call !10 min').text).toBe('Call');
    expect(extractQuickTokens('Call !10 d').text).toBe('Call d'); // a one-letter unit has no space
    expect(extractQuickTokens('Call !10min').alarms).toEqual([10]);
    expect(extractQuickTokens('Call !5 !5m').alarms).toEqual([5]);
    expect(extractQuickTokens('Call !0m').alarms).toEqual([0]);
  });

  it('keeps a "!" that is no reminder', () => {
    expect(extractQuickTokens('Party!').text).toBe('Party!');
    expect(extractQuickTokens('Wow !!').text).toBe('Wow !!');
    // Longer than four weeks: part of the title.
    expect(extractQuickTokens('Thing !9w')).toMatchObject({ text: 'Thing !9w', alarms: [] });
  });

  it('reads repeat phrases', () => {
    expect(extractQuickTokens('Gym every day 6pm')).toMatchObject({ text: 'Gym 6pm', repeat: { freq: 'DAILY', interval: 1 } });
    expect(extractQuickTokens('Review every week').repeat).toEqual({ freq: 'WEEKLY', interval: 1 });
    expect(extractQuickTokens('Standup every weekday 9am').repeat).toEqual({ freq: 'WEEKLY', interval: 1, weekdays: true });
    expect(extractQuickTokens('Rent every month').repeat).toEqual({ freq: 'MONTHLY', interval: 1 });
    expect(extractQuickTokens('Taxes every year').repeat).toEqual({ freq: 'YEARLY', interval: 1 });
    expect(extractQuickTokens('Trash every other week').repeat).toEqual({ freq: 'WEEKLY', interval: 2 });
    expect(extractQuickTokens('Bills every 3 months').repeat).toEqual({ freq: 'MONTHLY', interval: 3 });
  });

  it('does not take "weekly" alone, or "every" with something else', () => {
    expect(extractQuickTokens('Weekly review').repeat).toBeUndefined();
    expect(extractQuickTokens('Every good boy does fine').repeat).toBeUndefined();
    expect(extractQuickTokens('Hike every 0 days').repeat).toBeUndefined();
  });

  it('keeps the weekday of "every monday" for the date to be read from', () => {
    expect(extractQuickTokens('Yoga every Monday 7am')).toMatchObject({ text: 'Yoga on Monday 7am', repeat: { freq: 'WEEKLY', interval: 1, day: 1 } });
  });

  it('copes with tokens at the start and end, in any order', () => {
    const t = extractQuickTokens('!30m #gym Run every day');
    expect(t).toMatchObject({ text: 'Run', calendarQuery: 'gym', alarms: [30], repeat: { freq: 'DAILY' } });
  });
});

describe('matchCalendar', () => {
  it('prefers an exact name, then the beginning of a name, ignoring case and accents', () => {
    expect(matchCalendar('work', CALS)?.id).toBe('a|work');
    expect(matchCalendar('WORK', CALS)?.id).toBe('a|work');
    expect(matchCalendar('pers', CALS)?.id).toBe('a|personal');
    expect(matchCalendar('work-projects', CALS)?.id).toBe('a|wp');
    expect(matchCalendar('work_proj', CALS)?.id).toBe('a|wp');
    expect(matchCalendar('gym', CALS)?.id).toBe('a|gym');
    expect(matchCalendar('persönal', [{ name: 'Personal' }])?.name).toBe('Personal');
    expect(matchCalendar('Résumé', [{ name: 'resume' }])?.name).toBe('resume');
  });

  it('finds nothing for an unknown name, an empty one, or a word inside a name', () => {
    expect(matchCalendar('nope', CALS)).toBeUndefined();
    expect(matchCalendar('', CALS)).toBeUndefined();
    expect(matchCalendar('projects', CALS)).toBeUndefined();
  });

  it('takes the first of several that begin with the word', () => {
    expect(matchCalendar('w', CALS)?.id).toBe('a|work');
  });
});

describe('repeatRule', () => {
  const wed = at(2026, 10, 4, 10);
  it('builds the rules of the presets, with the interval', () => {
    expect(repeatRule({ freq: 'DAILY', interval: 1 }, wed)).toEqual({ freq: 'DAILY', interval: 1 });
    expect(repeatRule({ freq: 'WEEKLY', interval: 1 }, wed)).toEqual({ freq: 'WEEKLY', interval: 1, byDay: ['WE'] });
    expect(repeatRule({ freq: 'WEEKLY', interval: 2 }, wed)).toEqual({ freq: 'WEEKLY', interval: 2, byDay: ['WE'] });
    expect(repeatRule({ freq: 'WEEKLY', interval: 1, weekdays: true }, wed)).toEqual({ freq: 'WEEKLY', interval: 1, byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] });
    expect(repeatRule({ freq: 'WEEKLY', interval: 1, day: 1 }, wed)).toEqual({ freq: 'WEEKLY', interval: 1, byDay: ['MO'] });
    expect(repeatRule({ freq: 'MONTHLY', interval: 1 }, wed)).toEqual({ freq: 'MONTHLY', interval: 1, byMonthDay: [4] });
    expect(repeatRule({ freq: 'YEARLY', interval: 1 }, wed)).toEqual({ freq: 'YEARLY', interval: 1 });
  });
});

describe('parseQuickLine', () => {
  it('sets the calendar, the reminder and the repeat, and removes them from the title', () => {
    const e = line('Gym #gym fri 6pm !15m every week');
    expect(e).toMatchObject({ title: 'Gym', start: at(2026, 10, 6, 18, 0), calendar: { id: 'a|gym', name: 'Gym & Health' }, alarms: [15] });
    expect(e.rrule).toEqual({ freq: 'WEEKLY', interval: 1, byDay: ['FR'] });
  });

  it('says so for an unknown calendar and puts nothing in calendar', () => {
    const e = line('Lunch #nope tomorrow noon');
    expect(e.calendar).toBeUndefined();
    expect(e.unknownCalendar).toBe('nope');
    expect(e.title).toBe('Lunch');
  });

  it('reads "every monday" with no date as the coming Monday', () => {
    const e = line('Yoga every monday 7am');
    expect(e.start).toEqual(at(2026, 10, 9, 7, 0));
    expect(e.rrule).toEqual({ freq: 'WEEKLY', interval: 1, byDay: ['MO'] });
    expect(e.title).toBe('Yoga');
    expect(line('Yoga on every Monday 7am')).toMatchObject({ title: 'Yoga', start: at(2026, 10, 9, 7, 0) });
    expect(line('Yoga 7am @ Studio every Monday')).toMatchObject({ title: 'Yoga', start: at(2026, 10, 9, 7, 0), location: 'Studio' });
  });

  it('reads a place right when the # comes last', () => {
    const e = line('Dinner fri 7pm at Panera #personal');
    expect(e).toMatchObject({ title: 'Dinner', location: 'Panera', calendar: { id: 'a|personal' } });
  });

  it('leaves a line with no tokens exactly as quick add reads it', () => {
    for (const s of ['Lunch with Ola fri 12:30 at Panera', 'Trip to Florida nov 20-23', 'Read chapter 12 tomorrow', 'Breakfast 8am', 'Think about the garden', 'Issue #3 at 4pm']) {
      const plain = parseQuickEvent(s, NOW);
      const l = line(s);
      expect({ title: l.title, start: l.start, end: l.end, allDay: l.allDay, location: l.location, understood: l.understood }).toEqual(plain);
      expect(l.alarms).toEqual([]);
      expect(l.rrule).toBeUndefined();
    }
  });

  it('keeps a title that is only tokens empty (the dialog falls back to the typed text)', () => {
    expect(line('#work !5m').title).toBe('');
  });
});
