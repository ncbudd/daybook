// Daybook: an event from one line, Fantastical-style.
//   "Lunch with Alex fri 12:30 at Panera"     → Fri 12:30–13:30, where: Panera
//   "Dentist tomorrow 3-4:15pm @ 456 Oak Ave"
//   "Trip to Florida nov 20-23"               → all day, Nov 20–23
//   "Standup 9am for 15m"                      → today (or tomorrow if past), 9:00–9:15
// English, with US-style dates (month first: 11/12 is November 12th). Whatever
// is not a date, a time, a length or a place stays in the title.

import { externalLink } from '@/lib/externalLink';
import { spellTimes } from '@/lib/quickParse';

export interface QuickEvent {
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location: string;
  /** First http(s) address accepted by `externalLink`, taken out before dates and places. */
  url?: string;
  /** Whether a date or time was found at all (otherwise start is just "next hour"). */
  understood: boolean;
}

export interface QuickEventOptions {
  /** Whether to read "@ ..." and trailing "at ..." as a place (default true). Off for tasks, which have no place field. */
  places?: boolean;
  /** Whether to extract an http(s) URL into `url` (default true). Off for tasks and date-only parsing. */
  urls?: boolean;
}

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};
const WEEKDAYS: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};

/**
 * A month's name or its abbreviation, as a whole word ("dec", "december",
 * "sept"): not the start of another word ("Decorate", "Mark").
 */
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const monthOf = (name: string) => MONTHS[name.toLowerCase().slice(0, 3)];
/** A time alone as written after "@": "3pm", "15:30", "noon". */
/** Words that may follow a bare hour ("at 9 tomorrow"); any other word makes it a place ("at 21 Main St"). */
const DATE_WORD = /^(today|tonight|tomorrow|tmrw?|at|on|for|every|next|this|in|the|and|day|sun|sunday|mon|monday|tue|tues|tuesday|wed|weds|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday)$/i;
const TIME_ONLY = /^(\d{1,2}(:\d{2})?\s?(am|pm|a|p)?|noon|midnight)$/i;

const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** Whether day d exists in that month ("feb 30" does not). */
const realDay = (y: number, month: number, d: number) => d >= 1 && new Date(y, month, d).getMonth() === month;

interface Clock {
  h: number;
  m: number;
  /** "am"/"pm" written, or a 24-hour time: the hour needs no guessing. */
  sure: boolean;
}

/** "3", "3pm", "3:30", "15:30", "12:30am", "noon", "midnight". */
function parseClock(text: string): Clock | null {
  const t = text.toLowerCase().replace(/\./g, '');
  if (t === 'noon') return { h: 12, m: 0, sure: true };
  if (t === 'midnight') return { h: 0, m: 0, sure: true };
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (h > 23 || min > 59) return null;
  const ap = m[3]?.[0];
  if (ap) {
    if (h > 12 || h === 0) return null;
    if (ap === 'p' && h < 12) h += 12;
    if (ap === 'a' && h === 12) h = 0;
    return { h, m: min, sure: true };
  }
  return { h, m: min, sure: h >= 13 || h === 0 };
}

/** Business-hours guess for a bare hour ("at 3" is 3 PM, "at 9" is 9 AM). */
function guessHour(c: Clock): number {
  if (c.sure) return c.h;
  return c.h >= 1 && c.h <= 7 ? c.h + 12 : c.h;
}

/**
 * Only the date of a line ("dec 12", "next fri", "3/14/27", "tomorrow", "in 2
 * weeks"), or null when it holds none or anything besides. The date jump (lib/dateJump.ts) uses
 * the same reading as quick add.
 */
export function parseDateOnly(input: string, now = new Date()): Date | null {
  const out: { date: Date | null; title: string } = { date: null, title: '' };
  parseQuickEvent(input, now, 60, out, { urls: false });
  // Words left over mean it is not just a date.
  return out.title ? null : out.date;
}

/** Begins with a "3a" or "5th" that ends the name of a place ("Room 3a", "Bar on 5th"), not with a time or a date ("3p to 4p", "5th of december"). */
const NAME_END = new RegExp(`^(?:on\\s)?\\d{1,2}(?:[ap]|st|nd|rd|th)(?=\\s|$)(?!\\s(?:[-–]|(?:to|until|of|${MONTH})\\b))`, 'i');
/** Words that can end a name as well as be a day or a time: "Ruby Tuesday", "High Noon", "Club on the 9", "Joe's 9/11". */
const NAME_OR_WHEN = /^(?:sun|(?:sun|mon|tues|wednes|thurs|fri|satur)day|noon|midnight|(?:on\s)?the\s\d{1,2}|\d{1,2}\/\d{1,2})$/i;
/** The most words a date and a time take: "the 5th of december from 3pm to 4pm". */
const MAX_WHEN_WORDS = 9;

/**
 * "Lunch @ Panera tomorrow 3pm" as "Lunch tomorrow 3pm @ Panera": the words after an @ place that are nothing but
 * a date or a time are read as one, unless the line has its own before the place ("sat 8pm @ Club Friday"), or has a
 * day or a time there and the words may be part of the name ("3pm @ Ruby Tuesday").
 */
function placeLast(text: string, now: Date): string {
  const m = /\s@\s?([^@]+?)\s*$/.exec(text);
  const words = m ? m[1].split(' ') : [];
  if (!m || words.length < 2 || TIME_ONLY.test(m[1])) return text;
  const read = (part: string) => {
    const out: { date: Date | null; title: string } = { date: null, title: '' };
    const e = parseQuickEvent(part, now, 60, out);
    return { day: !!out.date, clock: e.understood && !e.allDay, only: e.understood && !out.title && !e.location };
  };
  const before = read(text.slice(0, m.index));
  // "Panera friday" is no name: its words would both have a capital, or none.
  const canBeName = (when: string, last: string) => NAME_OR_WHEN.test(when) && !(/^[a-z]+$/.test(when) && /^\p{Lu}/u.test(last));
  for (let i = Math.max(1, words.length - MAX_WHEN_WORDS); i < words.length; i++) {
    const when = words.slice(i).join(' ');
    if (NAME_END.test(when) || ((before.day || before.clock) && canBeName(when, words[i - 1]))) continue;
    const after = read(when);
    if (after.only && !(after.day && before.day) && !(after.clock && before.clock)) return `${text.slice(0, m.index)} ${when} @ ${words.slice(0, i).join(' ')} `;
  }
  return text;
}

export function parseQuickEvent(
  input: string,
  now = new Date(),
  defaultMinutes = 60,
  out?: { date: Date | null; title: string },
  options?: QuickEventOptions,
): QuickEvent {
  const places = options?.places ?? true;
  const urls = options?.urls ?? true;
  let text = ` ${input.trim().replace(/\s+/g, ' ')} `;
  const today = day0(now);
  let date: Date | null = null;
  let endDate: Date | null = null;
  let startClock: Clock | null = null;
  let endClock: Clock | null = null;
  let minutes: number | null = null;
  let location = '';
  let url: string | undefined;
  /**
   * Takes the first match `use` accepts. With `notAfterAt`, a match right after
   * "at" or "@" is passed over: there it begins a place ("at 5th Street Dental",
   * "at Sun Valley Diner", "at 5 May Plaza"), not a date.
   */
  const take = (re: RegExp, use: (m: RegExpExecArray) => boolean, notAfterAt = false) => {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    let m: RegExpExecArray | null;
    while ((m = g.exec(text))) {
      if (notAfterAt && /(?:\sat|@)\s?$/i.test(text.slice(0, m.index))) {
        g.lastIndex = m.index + 1;
        continue;
      }
      if (use(m)) {
        text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ');
        return;
      }
      g.lastIndex = m.index + 1;
    }
  };

  // Web address first, before dates, times and places so digits in it are never read as a time.
  if (urls) {
    take(/\s(https?:\/\/\S+?)[.,;:!?]?(?=\s)/i, (m) => {
      const href = externalLink(m[1]);
      if (!href) return false;
      url = href;
      return true;
    });
  }
  // "1 p.m." (as speech input writes it) reads as "1 pm".
  text = spellTimes(text.replace(/\b([ap])\.\s?m\.?(?=\s|$)/gi, '$1m'));

  // Length: "for 2h", "for 90 min", "for 1.5 hours".
  take(/\sfor\s(\d+(?:\.\d+)?)\s?(h|hr|hrs|hour|hours|m|min|mins|minute|minutes)\b/i, (m) => {
    const n = Number(m[1]);
    const mins = Math.round(/^h/i.test(m[2]) ? n * 60 : n);
    if (mins <= 0 || mins > 14 * 24 * 60) return false;
    minutes = mins;
    return true;
  });

  if (places) {
    text = placeLast(text, now);
    // A place: "@ somewhere" anywhere, else a trailing "at <not a time>".
    // "Meeting @ 3pm" names a time, not a place.
    take(/\s@\s?([^@]+?)\s*$/i, (m) => {
      const v = m[1].trim();
      if (TIME_ONLY.test(v)) return false;
      location = v;
      return !!location;
    });
  }

  // Date range first: "nov 20-23" is days, not 20:00–23:00.
  // Across months too: "dec 30-jan 2" ends in the next year.
  take(new RegExp(`\\s${MONTH}\\.?\\s(\\d{1,2})(?:st|nd|rd|th)?\\s?(?:-|–|to)\\s?(?:${MONTH}\\.?\\s?)?(\\d{1,2})(?:st|nd|rd|th)?(?=\\s)`, 'i'), (m) => {
    const month = monthOf(m[1]);
    const endMonth = m[3] ? monthOf(m[3]) : month;
    const a = Number(m[2]);
    const b = Number(m[4]);
    if (b > 31 || (endMonth === month && b < a)) return false;
    if (!realDay(2024, month, a) || !realDay(2024, endMonth, b)) return false;
    const wraps = endMonth < month ? 1 : 0;
    let year = today.getFullYear();
    if (new Date(year + wraps, endMonth, b) < today) year += 1;
    while (!realDay(year, month, a) || !realDay(year + wraps, endMonth, b)) year += 1; // "feb 28 - feb 29": the next leap year, not Mar 1
    date = new Date(year, month, a);
    endDate = new Date(year + wraps, endMonth, b);
    return true;
  });

  // Time range: "3-4pm", "3pm-4:30pm", "from 3 to 5", "15:00–16:30".
  take(/\s(?:from\s)?(\d{1,2}(?::\d{2})?\s?(?:am|pm|a|p)?|noon)\s?(?:-|–|to|until)\s?(\d{1,2}(?::\d{2})?\s?(?:am|pm|a|p)?|noon|midnight)(?=\s)/i, (m) => {
    let a = parseClock(m[1]);
    const b = parseClock(m[2]);
    if (!a || !b) return false;
    // "3-4pm" / "12-1am": the first takes the second's half of the day
    // unless that puts it at or after the end ("11-1pm", "11-12am").
    if (!a.sure && b.sure && /[ap]m?$/i.test(m[2]) && !/[ap]m?$/i.test(m[1])) {
      const pm = b.h >= 12;
      const sameH = pm ? (a.h === 12 ? 12 : a.h + 12) : a.h === 12 ? 0 : a.h;
      const otherH = pm ? (a.h === 12 ? 0 : a.h) : a.h === 12 ? 12 : a.h + 12;
      const fits = sameH * 60 + a.m < b.h * 60 + b.m;
      a = { h: fits ? sameH : otherH, m: a.m, sure: true };
    }
    startClock = a;
    endClock = b;
    return true;
  });

  // A single time: "at 3pm", "3:30pm", "noon", "at 15:30", "at 9".
  if (!startClock) {
    take(/\s(?:at\s|@\s?)?(\d{1,2}:\d{2}\s?(?:am|pm|a|p)?|\d{1,2}\s?(?:am|pm|a|p)|noon|midnight)(?=\s)/i, (m) => ((startClock = parseClock(m[1])), !!startClock));
  }
  // A bare "at 9" is an hour, unless a name follows it: "at 21 Main St" is a place.
  if (!startClock)
    take(/\s(?:at\s|@\s?)(\d{1,2})(?=\s)/i, (m) => {
      const rest = text.slice(m.index + m[0].length).trim();
      const next = rest.split(' ')[0] ?? '';
      if (/^[a-z]/i.test(next) && !DATE_WORD.test(next) && !new RegExp(`^${MONTH}\\.?\\s\\d`, 'i').test(rest)) return false;
      return (startClock = parseClock(m[1])), !!startClock;
    });
  /** A bare hour that ends the line right after a day: "Brunch sunday 11". */
  const hourAfterDay = (text: string | undefined) => {
    if (!text || startClock) return;
    startClock = parseClock(text);
  };

  // A date: today / tomorrow / weekday / "nov 12" / "12 nov" / "11/12" / "in 3 days" / "next week".
  if (!date) {
    take(/\s(today|tonight|tomorrow|tmrw?|day after tomorrow)(?:\s(?:at\s)?(\d{1,2}(?::\d{2})?)(?=\s$))?(?=\s)/i, (m) => {
      const w = m[1].toLowerCase();
      date = w.startsWith('day after') ? addDays(today, 2) : w.startsWith('tom') || w.startsWith('tmr') ? addDays(today, 1) : today;
      hourAfterDay(m[2]);
      if (w === 'tonight' && !startClock) startClock = { h: 19, m: 0, sure: true };
      // "dinner tonight at 8" is 8 PM.
      const sc = startClock as Clock | null;
      if (w === 'tonight' && sc && !sc.sure && sc.h >= 1 && sc.h <= 11) startClock = { h: sc.h + 12, m: sc.m, sure: true };
      return true;
    }, true);
  }
  if (!date) {
    take(/\s(?:on\s|this\s|next\s)?(sun|sunday|mon|monday|tue|tues|tuesday|wed|weds|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday)(?:\s(?:at\s)?(\d{1,2}(?::\d{2})?)(?=\s$))?(?=\s)/i, (m) => {
      const target = WEEKDAYS[m[1].toLowerCase()];
      hourAfterDay(m[2]);
      let diff = (target - today.getDay() + 7) % 7;
      // "fri", "this fri" and "next fri" all mean the coming Friday; the same weekday as today means a week on.
      if (diff === 0) diff = 7;
      date = addDays(today, diff);
      return true;
    }, true);
  }
  if (!date) {
    take(new RegExp(`\\s(?:on\\s)?${MONTH}\\.?\\s(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s(\\d{4}))?(?=\\s)`, 'i'), (m) => {
      const month = monthOf(m[1]);
      const d = Number(m[2]);
      if (month === undefined || d > 31) return false;
      let year = m[3] ? Number(m[3]) : today.getFullYear();
      if (!realDay(m[3] ? year : 2024, month, d)) return false;
      if (!m[3] && new Date(year, month, d) < today) year += 1;
      while (!m[3] && !realDay(year, month, d)) year += 1; // feb 29: the next leap year
      date = new Date(year, month, d);
      return true;
    }, true);
  }
  if (!date) {
    take(new RegExp(`\\s(?:on\\s)?(?:the\\s)?(\\d{1,2})(?:st|nd|rd|th)?\\s(?:of\\s)?${MONTH}\\.?(?:,?\\s(20\\d{2}))?(?=\\s)`, 'i'), (m) => {
      const month = monthOf(m[2]);
      const d = Number(m[1]);
      if (!realDay(m[3] ? Number(m[3]) : 2024, month, d)) return false;
      let year = m[3] ? Number(m[3]) : today.getFullYear();
      if (!m[3] && new Date(year, month, d) < today) year += 1;
      while (!m[3] && !realDay(year, month, d)) year += 1;
      date = new Date(year, month, d);
      return true;
    }, true);
  }
  if (!date) {
    take(/\s(?:on\s)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s)/, (m) => {
      const month = Number(m[1]) - 1;
      const d = Number(m[2]);
      if (month > 11 || d > 31) return false;
      let year = m[3] ? Number(m[3]) : today.getFullYear();
      if (year < 100) year += 2000;
      if (!realDay(m[3] ? year : 2024, month, d)) return false;
      if (!m[3] && new Date(year, month, d) < today) year += 1;
      while (!m[3] && !realDay(year, month, d)) year += 1; // feb 29: the next leap year
      date = new Date(year, month, d);
      return true;
    }, true);
  }
  // A day of the month alone: "the 23rd", "on the 5th", "23rd", "the 23". The next
  // time that day comes (today counts), skipping months too short for it.
  if (!date) {
    take(/\s(?:on\s)?(?:(?:the\s)(\d{1,2})(?:st|nd|rd|th)?|(\d{1,2})(?:st|nd|rd|th))(?=\s)/i, (m) => {
      const d = Number(m[1] ?? m[2]);
      if (d < 1 || d > 31) return false;
      let y = today.getFullYear();
      let mo = today.getMonth();
      if (d < today.getDate()) mo += 1;
      for (let i = 0; i < 12 && !realDay(y + Math.floor(mo / 12), mo % 12, d); i++) mo += 1;
      y += Math.floor(mo / 12);
      date = new Date(y, mo % 12, d);
      return true;
    }, true);
  }
  if (!date) {
    take(/\sin\s(\d{1,3})\s(days?|weeks?)(?=\s)/i, (m) => ((date = addDays(today, Number(m[1]) * (/^w/i.test(m[2]) ? 7 : 1))), true), true);
  }
  if (!date) take(/\snext\sweek(?=\s)/i, () => ((date = addDays(today, ((8 - today.getDay()) % 7) || 7)), true), true);

  // A place written as a trailing "at …" that was not a time.
  // A number may start it ("at 456 Oak Ave", "at 5th Street Dental"); a bare time or number does not.
  if (places && !location)
    take(/\sat\s([^@]+?)\s*$/i, (m) => {
      const v = m[1].trim();
      if (!v || TIME_ONLY.test(v) || /^\d+$/.test(v)) return false;
      location = v;
      return true;
    });

  const title = text.trim().replace(/\s+(on|at|from)$/i, '').trim();
  if (out) {
    out.date = date as Date | null;
    out.title = title;
  }
  const understood = !!(date || startClock);
  const urlPart = url ? { url } : {};
  const sc = startClock as Clock | null;
  const ec = endClock as Clock | null;

  if (!sc) {
    if (date) {
      const s = date as Date;
      const e = endDate ? addDays(endDate as Date, 1) : minutes && minutes >= 24 * 60 ? addDays(s, Math.round(minutes / 1440)) : addDays(s, 1);
      return { title, start: s, end: e, allDay: true, location, ...urlPart, understood };
    }
    // Nothing to go by: the next whole hour.
    const s = new Date(now);
    s.setMinutes(0, 0, 0);
    s.setHours(s.getHours() + 1);
    return { title, start: s, end: new Date(s.getTime() + (minutes ?? defaultMinutes) * 60000), allDay: false, location, ...urlPart, understood };
  }

  const startHour = guessHour(sc);
  let base = (date as Date | null) ?? today;
  let start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), startHour, sc.m);
  // A time with no date that has passed today means tomorrow.
  if (!date && start.getTime() < now.getTime()) {
    base = addDays(today, 1);
    start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), startHour, sc.m);
  }
  let end: Date;
  if (ec) {
    let endHour = ec.h;
    // A bare hour is the next time the clock says it: "6am-7" ends at 7 AM, "9-5" at 5 PM,
    // "8pm-12" at midnight, "10pm-2" at 2 AM.
    if (!ec.sure) for (endHour = ec.h % 12; endHour * 60 + ec.m <= startHour * 60 + sc.m; ) endHour += 12;
    end = new Date(start.getFullYear(), start.getMonth(), start.getDate(), endHour, ec.m);
    if (end <= start) {
      // Overnight ("10pm-1am"): the next day, same time.
      end = new Date(end.getTime());
      end.setDate(end.getDate() + 1);
    }
  } else {
    end = new Date(start.getTime() + (minutes ?? defaultMinutes) * 60000);
  }
  // "dec 1-3 9am-5pm": from the first day's start to the last day's end.
  if (endDate) {
    const last = endDate as Date;
    const days = Math.round((Date.UTC(last.getFullYear(), last.getMonth(), last.getDate()) - Date.UTC(base.getFullYear(), base.getMonth(), base.getDate())) / 86400000);
    end = new Date(end.getFullYear(), end.getMonth(), end.getDate() + days, end.getHours(), end.getMinutes());
  }
  return { title, start, end, allDay: false, location, ...urlPart, understood };
}
