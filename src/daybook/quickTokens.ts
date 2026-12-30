// Daybook: the extra words of a quick-add line (ENH-1), taken out before the
// date and time are read (quickEvent.ts):
//   #gym              the calendar named (exactly, else by its beginning)
//   !15m !1h !1d !2w  a reminder that long before the start (several allowed)
//   every day | week | weekday | weekend | month | year | other week | 2 weeks
//   every monday | other friday | tue and thu | mon, wed and fri | tue/thu | 15th | first monday
//   until dec 20 | until june | until 6/1  (only when the line has a repeat)
// Whatever is taken is removed from the title. English only, like the rest.
import type { RecurrenceFreq, RecurrenceRule } from '@/lib/ical/types';
import { endOfDayLocal, presetRule } from '@/lib/ical/recurrence';
import { takeReminders } from '@/lib/quickParse';
import { parseDateOnly, parseQuickEvent, type QuickEvent } from './quickEvent';

export interface QuickRepeat {
  freq: RecurrenceFreq;
  interval: number;
  /** "every weekday": Monday to Friday. */
  weekdays?: boolean;
  /** "every monday" or monthly by position ("every first monday"): 0 (Sunday) to 6. */
  day?: number;
  /** "every tue and thu", "every weekend": 0 (Sunday) to 6. */
  days?: number[];
  /** "every 15th", "every month on the 15th": 1 to 31. */
  monthDay?: number;
  /** "every first monday", "every 2nd tuesday", "every last friday": 1..4 or -1, paired with `day`. */
  pos?: number;
  /** "until dec 20", "until june": end of the last local day included. */
  until?: Date;
}

export interface QuickTokens {
  /** The line without the tokens. */
  text: string;
  /** What followed `#`, as typed. */
  calendarQuery?: string;
  /** Minutes before the start, in the order written, without repeats. */
  alarms: number[];
  repeat?: QuickRepeat;
  /** What followed "until", as typed. */
  untilText?: string;
}

const DAY_NAMES: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const DAY_WORD = '(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)';
const DAY_ITEM = `${DAY_WORD}s?`;
const DAY_SEP = '(?:,\\s*(?:(?:and|&)\\s+)?|\\s+(?:and|&)\\s+|\\s*\\/\\s*)';
const ORDINALS: Record<string, number> = { '1st': 1, first: 1, '2nd': 2, second: 2, '3rd': 3, third: 3, '4th': 4, fourth: 4, last: -1 };
const ORDINAL_WORD = '(1st|first|2nd|second|3rd|third|4th|fourth|last)';
const UNIT_FREQ: Record<string, RecurrenceFreq> = { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' };
const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};
const MONTH_WORD = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const squeeze = (s: string) => s.replace(/\s+/g, ' ');
const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** Date for "until ...": a single day via `parseDateOnly`, or a bare month name (its last day). */
function parseUntilDate(phrase: string, now: Date): Date | null {
  // Reject phrases that include a time, duration or place so we never swallow the rest of the line.
  if (/@|\b(?:at|for)\b|\b(?:noon|midnight)\b|\d{1,2}:\d{2}|\b\d{1,2}\s?(?:am|pm|a|p)\b/i.test(phrase)) return null;
  const date = parseDateOnly(phrase, now);
  if (date) {
    const check = parseQuickEvent(phrase, now, 60, undefined, { places: false, urls: false });
    if (!check.allDay || check.end.getTime() !== addDays(date, 1).getTime()) return null;
    return date;
  }
  const mm = new RegExp(`^${MONTH_WORD}\\.?(?:\\s+(\\d{4}))?$`, 'i').exec(phrase);
  if (!mm) return null;
  const month = MONTHS[mm[1].toLowerCase().slice(0, 3)];
  const today = day0(now);
  const year = mm[2] ? Number(mm[2]) : today.getFullYear();
  let last = new Date(year, month + 1, 0);
  if (!mm[2] && last < today) last = new Date(year + 1, month + 1, 0);
  return last;
}

/**
 * Extracts a repeat phrase and, when one is found, an optional "until <date>" end.
 * `keepSingleDay` leaves "on monday" in the text for standalone callers of `extractQuickTokens`.
 */
export function extractRepeat(paddedText: string, now = new Date(), keepSingleDay = true): { text: string; repeat?: QuickRepeat; untilText?: string } {
  let text = paddedText;
  let repeat: QuickRepeat | undefined;
  let untilText: string | undefined;

  // Repeats, the most specific phrase first. The first one found counts.
  const take = (re: RegExp, use: (m: RegExpExecArray) => { repeat: QuickRepeat; keep?: string } | null) => {
    if (repeat) return;
    const m = re.exec(text);
    const found = m && use(m);
    if (!m || !found) return;
    repeat = found.repeat;
    text = `${text.slice(0, m.index)} ${found.keep ?? ''} ${text.slice(m.index + m[0].length)}`;
  };

  take(/\s(?:on\s)?every\s(?:weekday|weekdays|work\s?day|work\s?days)(?=\s)/i, () => ({ repeat: { freq: 'WEEKLY', interval: 1, weekdays: true } }));
  take(/\s(?:on\s)?every\sweekends?(?=\s)/i, () => ({ repeat: { freq: 'WEEKLY', interval: 1, days: [6, 0] } }));
  take(new RegExp(`\\s(?:on\\s)?every\\s(?:month\\son\\s)?(?:the\\s)?${ORDINAL_WORD}\\s${DAY_WORD}(?:\\sof\\s(?:the\\s|each\\s)?month)?(?=\\s)`, 'i'), (m) => {
    const pos = ORDINALS[m[1].toLowerCase()];
    const day = DAY_NAMES[m[2].toLowerCase()];
    return pos === undefined || day === undefined ? null : { repeat: { freq: 'MONTHLY', interval: 1, pos, day } };
  });
  take(/\s(?:on\s)?every\smonth\son\s(?:the\s)?(\d{1,2})(?:st|nd|rd|th)?(?=\s)/i, (m) => {
    const d = Number(m[1]);
    return d >= 1 && d <= 31 ? { repeat: { freq: 'MONTHLY', interval: 1, monthDay: d } } : null;
  });
  take(/\severy\s(?:other|2nd|second)\s(day|week|month|year)(?=\s)/i, (m) => ({ repeat: { freq: UNIT_FREQ[m[1].toLowerCase()], interval: 2 } }));
  take(/\severy\s(\d{1,3})\s(day|week|month|year)s?(?=\s)/i, (m) => {
    const n = Number(m[1]);
    return n >= 1 ? { repeat: { freq: UNIT_FREQ[m[2].toLowerCase()], interval: n } } : null;
  });
  take(/\s(?:on\s)?every\s(?:the\s)?(\d{1,2})(?:st|nd|rd|th)(?:\sof\s(?:the\s|each\s)?month)?(?!\s+(?:day|week|month|year)s?\b)(?=\s)/i, (m) => {
    const d = Number(m[1]);
    return d >= 1 && d <= 31 ? { repeat: { freq: 'MONTHLY', interval: 1, monthDay: d } } : null;
  });
  take(new RegExp(`\\s(?:on\\s)?every\\s(?:(?:week\\s)?on\\s)?(${DAY_ITEM}(?:${DAY_SEP}${DAY_ITEM})+)(?=\\s)`, 'i'), (m) => {
    const dayRe = new RegExp(`\\b${DAY_WORD}s?\\b`, 'gi');
    const days: number[] = [];
    for (const dm of m[1].matchAll(dayRe)) {
      const d = DAY_NAMES[dm[1].toLowerCase()];
      if (d !== undefined && !days.includes(d)) days.push(d);
    }
    return days.length ? { repeat: { freq: 'WEEKLY', interval: 1, days } } : null;
  });
  take(new RegExp(`\\s(?:on\\s)?every\\sother\\s${DAY_WORD}(?=\\s)`, 'i'), (m) => ({ repeat: { freq: 'WEEKLY', interval: 2, day: DAY_NAMES[m[1].toLowerCase()] } }));
  // "every monday": weekly on that day; standalone callers keep "on monday" for date reading.
  take(new RegExp(`\\s(?:on\\s)?every\\s(?:(?:week\\s)?on\\s)?${DAY_WORD}s?(?=\\s)`, 'i'), (m) => {
    const day = DAY_NAMES[m[1].toLowerCase()];
    return day === undefined ? null : { repeat: { freq: 'WEEKLY', interval: 1, day }, keep: keepSingleDay ? `on ${m[1]}` : undefined };
  });
  take(/\severy\s(day|week|month|year)(?=\s)/i, (m) => ({ repeat: { freq: UNIT_FREQ[m[1].toLowerCase()], interval: 1 } }));

  // An end date counts only when the line has a repeat ("Until dawn movie fri 8pm" stays a title).
  if (repeat) {
    text = ` ${squeeze(text).trim()} `;
    const untilRe = /\suntil\s/gi;
    let m: RegExpExecArray | null;
    while ((m = untilRe.exec(text))) {
      const after = text.slice(m.index + m[0].length);
      const words = after.trim().split(' ').filter(Boolean);
      let matchedLen = 0;
      let end: Date | null = null;
      for (let n = Math.min(4, words.length); n >= 1; n--) {
        const phrase = words.slice(0, n).join(' ');
        const parsed = parseUntilDate(phrase, now);
        if (parsed) {
          end = parsed;
          matchedLen = phrase.length;
          break;
        }
      }
      if (end) {
        repeat = { ...repeat, until: endOfDayLocal(end) };
        untilText = after.slice(0, matchedLen);
        text = `${text.slice(0, m.index)} ${after.slice(matchedLen)}`;
        break;
      }
    }
  }

  return { text: squeeze(text), repeat, untilText };
}

/** Words that count from today, wherever the first one falls. */
const FROM_TODAY = /\b(?:today|tonight|tomorrow|tmrw?|days?|weeks?|months?|next|this|in)\b/i;

/**
 * The repeat with an end that is not before its first day `start`, or it would never happen: a day or month typed without
 * a year is the next one after `start`; any other end is left out, and comes back as `left` for the title.
 */
export function endAfterStart(repeat: QuickRepeat | undefined, untilText: string | undefined, start: Date): { repeat?: QuickRepeat; left?: string } {
  if (!repeat?.until || !untilText || repeat.until >= start) return { repeat };
  const next = FROM_TODAY.test(untilText) ? null : parseUntilDate(untilText.trim(), start);
  if (next && endOfDayLocal(next) >= start) return { repeat: { ...repeat, until: endOfDayLocal(next) } };
  return { repeat: { ...repeat, until: undefined }, left: `until ${untilText.trim()}` };
}

/** Takes the calendar, reminder and repeat tokens out of a line. */
export function extractQuickTokens(input: string, now = new Date(), options?: { keepSingleDay?: boolean }): QuickTokens {
  let text = ` ${squeeze(input.trim())} `;
  let calendarQuery: string | undefined;

  // The first #name is the calendar; a second one is removed too.
  text = text.replace(/(?<=\s)#(\p{L}[\p{L}\p{N}_-]*)(?=\s)/giu, (_all, name: string) => {
    calendarQuery ??= name;
    return '';
  });

  // Reminders: !15m, !1h, !2d, !1w; a bare number is minutes.
  const reminders = takeReminders(text);
  text = reminders.text;
  const alarms = reminders.found.map((r) => r.minutes);

  const rep = extractRepeat(text, now, options?.keepSingleDay ?? true);
  return { text: squeeze(rep.text).trim(), calendarQuery, alarms, repeat: rep.repeat, untilText: rep.untilText };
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

/** Whether `repeat` names specific days of the week or month, so it determines its own start date. */
export function hasSpecificDay(repeat: QuickRepeat): boolean {
  return !!(repeat.weekdays || repeat.days?.length || repeat.day !== undefined || repeat.monthDay !== undefined || repeat.pos !== undefined);
}

function nthWeekdayOfMonth(year: number, month: number, day: number, pos: number): Date {
  if (pos === -1) {
    const last = new Date(year, month + 1, 0);
    const diff = (last.getDay() - day + 7) % 7;
    return new Date(year, month, last.getDate() - diff);
  }
  const first = new Date(year, month, 1);
  const diff = (day - first.getDay() + 7) % 7;
  return new Date(year, month, 1 + diff + (pos - 1) * 7);
}

/** First local calendar day on or after `from` that fits `repeat`. */
export function firstMatchingDay(repeat: QuickRepeat, from: Date): Date {
  const base = day0(from);
  if (repeat.weekdays) {
    for (let i = 0; i < 7; i++) {
      const d = addDays(base, i);
      if (d.getDay() >= 1 && d.getDay() <= 5) return d;
    }
  }
  if (repeat.days?.length) {
    for (let i = 0; i < 7; i++) {
      const d = addDays(base, i);
      if (repeat.days.includes(d.getDay())) return d;
    }
  }
  if (repeat.pos !== undefined && repeat.day !== undefined) {
    const cand = nthWeekdayOfMonth(base.getFullYear(), base.getMonth(), repeat.day, repeat.pos);
    return cand >= base ? cand : nthWeekdayOfMonth(base.getFullYear(), base.getMonth() + 1, repeat.day, repeat.pos);
  }
  if (repeat.monthDay !== undefined) {
    const md = repeat.monthDay;
    const y = base.getFullYear();
    const mo = base.getMonth() + (md < base.getDate() ? 1 : 0);
    for (let i = 0; i < 12; i++) {
      const d: Date = new Date(y, mo + i, md);
      if (d.getDate() === md) return d;
    }
  }
  if (repeat.day !== undefined) {
    for (let i = 0; i < 7; i++) {
      const d = addDays(base, i);
      if (d.getDay() === repeat.day) return d;
    }
  }
  return base;
}

/** The rule of a repeat phrase for an event or task starting at `start`. */
export function repeatRule(repeat: QuickRepeat, start: Date): RecurrenceRule {
  let rule: RecurrenceRule;
  if (repeat.weekdays) rule = presetRule('weekdays', start)!;
  else if (repeat.days?.length) rule = { freq: 'WEEKLY', interval: repeat.interval, byDay: repeat.days.map((d) => DAY_CODES[d]) };
  else if (repeat.pos !== undefined && repeat.day !== undefined) rule = { freq: 'MONTHLY', interval: repeat.interval, byDay: [`${repeat.pos}${DAY_CODES[repeat.day]}`] };
  else if (repeat.monthDay !== undefined) rule = { freq: 'MONTHLY', interval: repeat.interval, byMonthDay: [repeat.monthDay] };
  else if (repeat.day !== undefined) rule = { freq: 'WEEKLY', interval: repeat.interval, byDay: [DAY_CODES[repeat.day]] };
  else {
    const base =
      repeat.freq === 'DAILY'
        ? presetRule('daily', start)
        : repeat.freq === 'WEEKLY'
          ? presetRule('weekly', start)
          : repeat.freq === 'MONTHLY'
            ? presetRule('monthly', start)
            : presetRule('yearly', start);
    rule = { ...base!, interval: repeat.interval };
  }
  return repeat.until ? { ...rule, until: repeat.until } : rule;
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

/** Shifts `date` by whole calendar days while keeping its local wall-clock time across DST changes. */
function shiftDays(date: Date, deltaDays: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + deltaDays, date.getHours(), date.getMinutes());
}

/** A quick-add line with its tokens: `parseQuickEvent` on what is left of it. */
export function parseQuickLine(input: string, calendars: readonly { id: string; name: string }[], now = new Date(), defaultMinutes = 60): QuickLine {
  const tokens = extractQuickTokens(input, now, { keepSingleDay: false });
  const out: { date: Date | null; title: string } = { date: null, title: '' };
  let event = parseQuickEvent(tokens.text, now, defaultMinutes, out);
  if (tokens.repeat && !out.date && hasSpecificDay(tokens.repeat)) {
    if (event.understood) {
      // A time without an explicit date: start on the first day fitting the rule, today only if its time is still ahead.
      const day = firstMatchingDay(tokens.repeat, day0(event.start));
      const delta = Math.round((Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) - Date.UTC(event.start.getFullYear(), event.start.getMonth(), event.start.getDate())) / 86400000);
      event = { ...event, start: shiftDays(event.start, delta), end: shiftDays(event.end, delta) };
    } else {
      const day = firstMatchingDay(tokens.repeat, day0(now));
      event = { ...event, start: day, end: addDays(day, 1), allDay: true, understood: true };
    }
  }
  const match = tokens.calendarQuery ? matchCalendar(tokens.calendarQuery, calendars) : undefined;
  const { repeat, left } = endAfterStart(tokens.repeat, tokens.untilText, event.start);
  if (left) event = { ...event, title: `${event.title} ${left}`.trim() };
  return {
    ...event,
    calendar: match && { id: match.id, name: match.name },
    calendarQuery: tokens.calendarQuery,
    unknownCalendar: tokens.calendarQuery && !match ? tokens.calendarQuery : undefined,
    alarms: tokens.alarms,
    repeat,
    rrule: repeat && repeatRule(repeat, event.start),
  };
}
