// Daybook: the extra words of a quick-add line (ENH-1), taken out before the
// date and time are read (quickEvent.ts):
//   #gym              the calendar named (exactly, else by its beginning)
//   !15m !1h !1d !2w  a reminder that long before the start (several allowed)
//   every day | week | weekday | month | year | other week | 2 weeks | monday
// Whatever is taken is removed from the title. English only, like the rest.
import type { RecurrenceFreq, RecurrenceRule } from '@/lib/ical/types';
import { presetRule } from '@/lib/ical/recurrence';
import { parseQuickEvent, type QuickEvent } from './quickEvent';

export interface QuickRepeat {
  freq: RecurrenceFreq;
  interval: number;
  /** "every weekday": Monday to Friday. */
  weekdays?: boolean;
  /** "every monday": 0 (Sunday) to 6. */
  day?: number;
}

export interface QuickTokens {
  /** The line without the tokens. */
  text: string;
  /** What followed `#`, as typed. */
  calendarQuery?: string;
  /** Minutes before the start, in the order written, without repeats. */
  alarms: number[];
  repeat?: QuickRepeat;
}

const DAY_NAMES: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const DAY_WORD = '(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)';
const UNIT_FREQ: Record<string, RecurrenceFreq> = { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' };

/** The longest reminder taken: four weeks. A larger number is more likely part of the title. */
export const MAX_QUICK_ALARM_MINUTES = 28 * 1440;

const squeeze = (s: string) => s.replace(/\s+/g, ' ');

/** Minutes of "15", "15m", "1h", "2d", "1w"; null for a number with a unit that does not exist. */
function alarmMinutes(n: number, unit: string | undefined): number | null {
  const u = (unit ?? 'm').toLowerCase();
  const per = u.startsWith('m') ? 1 : u.startsWith('h') ? 60 : u.startsWith('d') ? 1440 : u.startsWith('w') ? 10080 : 0;
  if (!per) return null;
  const minutes = n * per;
  return minutes <= MAX_QUICK_ALARM_MINUTES ? minutes : null;
}

/** Takes the calendar, reminder and repeat tokens out of a line. */
export function extractQuickTokens(input: string): QuickTokens {
  let text = ` ${squeeze(input.trim())} `;
  const alarms: number[] = [];
  let calendarQuery: string | undefined;
  let repeat: QuickRepeat | undefined;

  // The first #name is the calendar; a second one is removed too.
  text = text.replace(/(?<=\s)#(\p{L}[\p{L}\p{N}_-]*)(?=\s)/giu, (_all, name: string) => {
    calendarQuery ??= name;
    return '';
  });

  // Reminders: !15m, !1h, !2d, !1w; a bare number is minutes.
  // A one-letter unit sticks to the number (!15m); a longer one may follow a space (!15 min).
  text = text.replace(/(?<=\s)!(\d{1,4})(?:([mhdw])|\s?(min|mins|minutes?|hr|hrs|hours?|days?|wk|wks|weeks?))?(?=\s)/gi, (all, n: string, short: string | undefined, long: string | undefined) => {
    const minutes = alarmMinutes(Number(n), short ?? long);
    if (minutes === null) return all;
    if (!alarms.includes(minutes)) alarms.push(minutes);
    return '';
  });

  // Repeats, the most specific phrase first. The first one found counts.
  const take = (re: RegExp, use: (m: RegExpExecArray) => { repeat: QuickRepeat; keep?: string } | null) => {
    if (repeat) return;
    const m = re.exec(text);
    const found = m && use(m);
    if (!m || !found) return;
    repeat = found.repeat;
    text = `${text.slice(0, m.index)} ${found.keep ?? ''} ${text.slice(m.index + m[0].length)}`;
  };
  take(/\severy\s(?:weekday|weekdays|work\s?day|work\s?days)(?=\s)/i, () => ({ repeat: { freq: 'WEEKLY', interval: 1, weekdays: true } }));
  take(/\severy\s(?:other|2nd|second)\s(day|week|month|year)(?=\s)/i, (m) => ({ repeat: { freq: UNIT_FREQ[m[1].toLowerCase()], interval: 2 } }));
  take(/\severy\s(\d{1,3})\s(day|week|month|year)s?(?=\s)/i, (m) => {
    const n = Number(m[1]);
    return n >= 1 ? { repeat: { freq: UNIT_FREQ[m[2].toLowerCase()], interval: n } } : null;
  });
  take(/\severy\s(day|week|month|year)(?=\s)/i, (m) => ({ repeat: { freq: UNIT_FREQ[m[1].toLowerCase()], interval: 1 } }));
  // "every monday": weekly on that day, and the word stays for the date to be read from.
  take(new RegExp(`\\severy\\s${DAY_WORD}s?(?=\\s)`, 'i'), (m) => {
    const day = DAY_NAMES[m[1].toLowerCase()];
    return day === undefined ? null : { repeat: { freq: 'WEEKLY', interval: 1, day }, keep: m[1] };
  });

  return { text: squeeze(text).trim(), calendarQuery, alarms, repeat };
}

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The calendar `#query` means: its name exactly, else the first whose name begins with it (case and accents ignored). */
export function matchCalendar<T extends { name: string }>(query: string, calendars: readonly T[]): T | undefined {
  const q = fold(query);
  if (!q) return undefined;
  return calendars.find((c) => fold(c.name) === q) ?? calendars.find((c) => fold(c.name).startsWith(q));
}

/** The rule of a repeat phrase for an event starting at `start`. */
export function repeatRule(repeat: QuickRepeat, start: Date): RecurrenceRule {
  if (repeat.weekdays) return presetRule('weekdays', start)!;
  if (repeat.day !== undefined) return { freq: 'WEEKLY', interval: repeat.interval, byDay: [['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][repeat.day]] };
  const rule =
    repeat.freq === 'DAILY'
      ? presetRule('daily', start)
      : repeat.freq === 'WEEKLY'
        ? presetRule('weekly', start)
        : repeat.freq === 'MONTHLY'
          ? presetRule('monthly', start)
          : presetRule('yearly', start);
  return { ...rule!, interval: repeat.interval };
}

export interface QuickLine extends QuickEvent {
  /** The calendar `#name` chose; none when it named nothing or nothing was named (the default one gets the event). */
  calendar?: { id: string; name: string };
  /** The `#name` as typed, whether or not a calendar matched it. */
  calendarQuery?: string;
  /** A `#name` that matched no calendar: the preview says so. */
  unknownCalendar?: string;
  /** Reminders asked for with `!`, minutes before the start; empty: the calendar's own. */
  alarms: number[];
  repeat?: QuickRepeat;
  rrule?: RecurrenceRule;
}

/** A quick-add line with its tokens: `parseQuickEvent` on what is left of it. */
export function parseQuickLine(input: string, calendars: readonly { id: string; name: string }[], now = new Date(), defaultMinutes = 60): QuickLine {
  const tokens = extractQuickTokens(input);
  const event = parseQuickEvent(tokens.text, now, defaultMinutes);
  const match = tokens.calendarQuery ? matchCalendar(tokens.calendarQuery, calendars) : undefined;
  return {
    ...event,
    calendar: match && { id: match.id, name: match.name },
    calendarQuery: tokens.calendarQuery,
    unknownCalendar: tokens.calendarQuery && !match ? tokens.calendarQuery : undefined,
    alarms: tokens.alarms,
    repeat: tokens.repeat,
    rrule: tokens.repeat && repeatRule(tokens.repeat, event.start),
  };
}
