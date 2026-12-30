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

describe('extended repeat phrases and end dates', () => {
  it('reads several days of the week and every weekend', () => {
    expect(line('Gym every tue and thu 6pm')).toMatchObject({
      title: 'Gym',
      start: at(2026, 10, 5, 18, 0),
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['TU', 'TH'] },
    });
    expect(line('Class every mon, wed and fri 10am')).toMatchObject({
      title: 'Class',
      // 10am already passed on Wed Nov 4 (NOW is 10:15), so Friday Nov 6 is first.
      start: at(2026, 10, 6, 10, 0),
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['MO', 'WE', 'FR'] },
    });
    expect(line('Class every mon, wed and fri 11am').start).toEqual(at(2026, 10, 4, 11, 0));
    expect(line('Gym every tue/thu 6pm').rrule).toEqual({ freq: 'WEEKLY', interval: 1, byDay: ['TU', 'TH'] });
    expect(line('Gym on every tue and thu 6pm')).toMatchObject({
      title: 'Gym',
      start: at(2026, 10, 5, 18, 0),
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['TU', 'TH'] },
    });
    expect(line('Gym every week on tue and thu 6pm').rrule).toEqual({ freq: 'WEEKLY', interval: 1, byDay: ['TU', 'TH'] });
    expect(line('Hike every weekend 9am')).toMatchObject({
      title: 'Hike',
      start: at(2026, 10, 7, 9, 0),
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['SA', 'SU'] },
    });
  });

  it('reads monthly by day and monthly by weekday position', () => {
    expect(line('Rent every 1st')).toMatchObject({
      title: 'Rent',
      start: at(2026, 11, 1),
      end: at(2026, 11, 2),
      allDay: true,
      understood: true,
      rrule: { freq: 'MONTHLY', interval: 1, byMonthDay: [1] },
    });
    expect(line('Pay bill every 15th')).toMatchObject({
      title: 'Pay bill',
      start: at(2026, 10, 15),
      allDay: true,
      rrule: { freq: 'MONTHLY', interval: 1, byMonthDay: [15] },
    });
    expect(line('Pay bill every month on the 15th')).toMatchObject({
      title: 'Pay bill',
      start: at(2026, 10, 15),
      rrule: { freq: 'MONTHLY', interval: 1, byMonthDay: [15] },
    });
    // November has 30 days, so every 31st skips to December 31.
    expect(line('Summary every 31st').start).toEqual(at(2026, 11, 31));
    expect(line('Book club every first monday 7pm')).toMatchObject({
      title: 'Book club',
      start: at(2026, 11, 7, 19, 0),
      allDay: false,
      rrule: { freq: 'MONTHLY', interval: 1, byDay: ['1MO'] },
    });
    expect(line('Sync every 2nd tuesday of the month 10am')).toMatchObject({
      title: 'Sync',
      start: at(2026, 10, 10, 10, 0),
      rrule: { freq: 'MONTHLY', interval: 1, byDay: ['2TU'] },
    });
    expect(line('Retro every last friday 4pm')).toMatchObject({
      title: 'Retro',
      start: at(2026, 10, 27, 16, 0),
      rrule: { freq: 'MONTHLY', interval: 1, byDay: ['-1FR'] },
    });
    expect(line('Retro every last friday of the month')).toMatchObject({
      title: 'Retro',
      start: at(2026, 10, 27),
      allDay: true,
      rrule: { freq: 'MONTHLY', interval: 1, byDay: ['-1FR'] },
    });
    expect(extractQuickTokens('Check every 32nd').repeat).toBeUndefined();
  });

  it('lets an explicit date win over the repeat start, and counts today only while its time is ahead', () => {
    expect(line('Gym nov 10 every tue and thu 6pm')).toMatchObject({
      title: 'Gym',
      start: at(2026, 10, 10, 18, 0),
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['TU', 'TH'] },
    });
    expect(line('Rent jan 1 every 1st').start).toEqual(at(2027, 0, 1));
    const tueMorning = new Date(2026, 10, 3, 10, 15);
    const tueEvening = new Date(2026, 10, 3, 19, 0);
    expect(parseQuickLine('Gym every tue and thu 6pm', CALS, tueMorning).start).toEqual(at(2026, 10, 3, 18, 0));
    expect(parseQuickLine('Gym every tue and thu 6pm', CALS, tueEvening).start).toEqual(at(2026, 10, 5, 18, 0));
  });

  it('reads until end dates only when the line has a repeat, inclusive of the end day', () => {
    expect(line('Gym every tue and thu 6pm until dec 20')).toMatchObject({
      title: 'Gym',
      start: at(2026, 10, 5, 18, 0),
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['TU', 'TH'], until: new Date(2026, 11, 20, 23, 59, 59) },
    });
    expect(line('Rent every 1st until june')).toMatchObject({
      title: 'Rent',
      allDay: true,
      rrule: { freq: 'MONTHLY', interval: 1, byMonthDay: [1], until: new Date(2027, 5, 30, 23, 59, 59) },
    });
    expect(line('Standup every weekday 9am until 6/1')).toMatchObject({
      title: 'Standup',
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['MO', 'TU', 'WE', 'TH', 'FR'], until: new Date(2027, 5, 1, 23, 59, 59) },
    });
    // "until" followed by a time range end is still a time range, not a recurrence end.
    expect(line('Standup every weekday 9am until 10am')).toMatchObject({
      title: 'Standup',
      start: at(2026, 10, 5, 9, 0),
      end: at(2026, 10, 5, 10, 0),
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] },
    });
    expect(line('Standup every weekday 9am until 10am').rrule?.until).toBeUndefined();
  });

  it('does not read plain titles or bare frequency words as repeats or dates', () => {
    expect(line('Weekly report fri')).toMatchObject({ title: 'Weekly report', start: at(2026, 10, 6), rrule: undefined });
    expect(line('Daily log tomorrow')).toMatchObject({ title: 'Daily log', start: at(2026, 10, 5), rrule: undefined });
    expect(line('Monthly budget nov 10')).toMatchObject({ title: 'Monthly budget', start: at(2026, 10, 10), rrule: undefined });
    expect(line('Every breath you take')).toMatchObject({ title: 'Every breath you take', understood: false, rrule: undefined });
    expect(line('Review every document fri')).toMatchObject({ title: 'Review every document', start: at(2026, 10, 6), rrule: undefined });
    expect(line('Everyday carry list')).toMatchObject({ title: 'Everyday carry list', understood: false, rrule: undefined });
    expect(line('Until dawn movie fri 8pm')).toMatchObject({ title: 'Until dawn movie', start: at(2026, 10, 6, 20, 0), rrule: undefined });
  });

  it('keeps URL extraction working alongside tokens', () => {
    expect(line('Dentist fri 3pm https://example.com/x #work !15m')).toMatchObject({
      title: 'Dentist',
      start: at(2026, 10, 6, 15, 0),
      url: 'https://example.com/x',
      calendar: { id: 'a|work', name: 'Work' },
      alarms: [15],
    });
  });
});

describe('until', () => {
  // Wednesday 30 December 2026.
  const now = new Date(2026, 11, 30, 14);
  const line = (s: string, from = now) => parseQuickLine(s, [], from);

  it('never ends a repeat before it starts', () => {
    // The day typed has passed when the first one comes: the next such day.
    expect(line('Billing every 20th until 10th', new Date(2026, 2, 5, 9))).toMatchObject({ title: 'Billing', start: new Date(2026, 2, 20), rrule: { until: new Date(2026, 3, 10, 23, 59, 59) } });
    expect(line('Course jan 4 2027 every monday until march', new Date(2026, 2, 1, 9))).toMatchObject({ title: 'Course', start: new Date(2027, 0, 4), rrule: { until: new Date(2027, 2, 31, 23, 59, 59) } });
    // Today and a past year mean what they say: no end, and the words stay to be seen.
    const today = line('Standup every day 9am until today');
    expect(today).toMatchObject({ title: 'Standup until today', start: new Date(2026, 11, 31, 9) });
    expect(today.rrule).toEqual(expect.objectContaining({ freq: 'DAILY' }));
    expect(today.rrule!.until).toBeUndefined();
    expect(line('Gym every friday until may 1 2020')).toMatchObject({ title: 'Gym until may 1 2020', start: new Date(2027, 0, 1) });
    // Still today: it counts.
    expect(line('Standup every day 4pm until today').rrule!.until).toEqual(new Date(2026, 11, 30, 23, 59, 59));
  });

  it('reads a year after the day and month', () => {
    expect(line('Class every monday until 15 june 2027', new Date(2026, 2, 1, 9))).toMatchObject({ title: 'Class', rrule: { until: new Date(2027, 5, 15, 23, 59, 59) } });
    expect(line('Party 15 june 2028')).toMatchObject({ title: 'Party', start: new Date(2028, 5, 15) });
    expect(line('Flight 29 feb 2027').understood).toBe(false);
  });
});

describe('every other weekday', () => {
  it('repeats every two weeks from the next one', () => {
    // Wednesday 30 December 2026.
    const line = parseQuickLine('Trash every other friday 7am', [], new Date(2026, 11, 30, 12));
    expect(line).toMatchObject({ title: 'Trash', start: new Date(2027, 0, 1, 7), rrule: { freq: 'WEEKLY', interval: 2, byDay: ['FR'] } });
  });
});
