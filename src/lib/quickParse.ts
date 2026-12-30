// Tiny natural-language parser for quick-add task titles (English).
// Recognises a trailing (or leading) date phrase and an optional "!" priority:
//   "Call Anna tomorrow", "Pay rent fri", "Report tomorrow", "Dentist 24.10",
//   "Submit report !!" (priority high), "Buy milk next week". A time may follow
//   the date ("Call Anna fri 3pm", "Pay rent 2026-12-25 at 15:30"), and a
//   reminder may stand anywhere ("Call Anna fri 3pm !10m", "Pay rent fri !1d").
const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};

export interface QuickParseResult {
  title: string;
  due?: Date;
  /** `due` has a time of day. */
  timed?: true;
  priority?: number;
  /** Reminders, minutes before `due` (without a time: before the start of its day). */
  alarms?: number[];
}

/** The longest reminder taken: four weeks. A larger number is more likely part of the title. */
const MAX_QUICK_ALARM_MINUTES = 28 * 1440;

/** Minutes of "15", "15m", "1h", "2d", "1w"; null for a number with a unit that does not exist. */
function alarmMinutes(n: number, unit: string | undefined): number | null {
  const u = (unit ?? 'm').toLowerCase();
  const per = u.startsWith('m') ? 1 : u.startsWith('h') ? 60 : u.startsWith('d') ? 1440 : u.startsWith('w') ? 10080 : 0;
  if (!per) return null;
  const minutes = n * per;
  return minutes <= MAX_QUICK_ALARM_MINUTES ? minutes : null;
}

/**
 * Takes the reminders (!15m, !1h, !2d, !1w; a bare number is minutes) out of `text`, which has a space at either
 * end; each with what was written. For the quick add of events (quickTokens.ts) and of tasks.
 */
export function takeReminders(text: string): { text: string; found: { minutes: number; written: string }[] } {
  const found: { minutes: number; written: string }[] = [];
  // A one-letter unit sticks to the number (!15m); a longer one may follow a space (!15 min).
  const rest = text.replace(/(?<=\s)!(\d{1,4})(?:([mhdw])|\s?(min|mins|minutes?|hr|hrs|hours?|days?|wk|wks|weeks?))?(?=\s)/gi, (all: string, n: string, short: string | undefined, long: string | undefined) => {
    const minutes = alarmMinutes(Number(n), short ?? long);
    if (minutes === null) return all;
    if (!found.some((r) => r.minutes === minutes)) found.push({ minutes, written: all });
    return '';
  });
  return { text: rest, found };
}

/**
 * Puts the colon into times typed without one: "1230pm" is "12:30pm", "1130-1pm" is "11:30-1pm". Only with am or
 * pm behind it (a bare 1230 can be anything), and only for hours a clock has. On a small keyboard ":" takes two keys.
 */
export function spellTimes(text: string): string {
  const clock = (digits: string) => {
    const m = /^(\d{1,2}):?([0-5]\d)$/.exec(digits);
    return m && Number(m[1]) >= 1 && Number(m[1]) <= 12 ? `${Number(m[1])}:${m[2]}` : null;
  };
  return text.replace(/(?<![^\s@])(?:(\d{1,4})(\s?(?:am|pm)?\s?(?:[-–]|to|until)\s?))?(\d{1,4}|\d{1,2}:\d{2})(?=\s?(?:am|pm)(?:[\s,.;!?]|$))/gi, (_all: string, from: string | undefined, between: string | undefined, end: string) => {
    const start = from ? `${from.length > 2 ? (clock(from) ?? from) : from}${between}` : '';
    return `${start}${end.length > 2 ? (clock(end) ?? end) : end}`;
  });
}

/** "3pm", "3:30 pm", "15:30", "at 9am": a time of day that needs no guessing. */
function matchTime(phrase: string): { h: number; m: number } | undefined {
  const m = /^(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s?(am|pm)?$/i.exec(phrase.trim());
  if (!m || (!m[2] && !m[3])) return undefined;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (min > 59 || h > 23 || (m[3] && (h < 1 || h > 12))) return undefined;
  if (m[3]) h = (h % 12) + (/^p/i.test(m[3]) ? 12 : 0);
  return { h, m: min };
}

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** Whether this device writes dates month first (11/22/2026), as in the US. */
export function writesMonthFirst(locale?: string): boolean {
  try {
    const parts = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date(2000, 10, 22));
    return parts.findIndex((x) => x.type === 'month') < parts.findIndex((x) => x.type === 'day');
  } catch {
    return false;
  }
}

const monthFirst = writesMonthFirst();

/** The day `day` of month `month` (0-11) of `year` when there is one ("2/30" is none). */
function realDate(year: number, month: number, day: number): Date | undefined {
  const d = new Date(year, month, day);
  return d.getMonth() === month && d.getDate() === day ? d : undefined;
}

function matchDate(phrase: string, now: Date): Date | undefined {
  const p = phrase.toLowerCase().trim();
  const today = startOfDay(now);
  if (['today', 'tonight'].includes(p)) return today;
  if (['tomorrow', 'tmr'].includes(p)) return addDays(today, 1);
  if (['day after tomorrow'].includes(p)) return addDays(today, 2);
  if (['next week'].includes(p)) {
    const toMonday = (8 - today.getDay()) % 7 || 7;
    return addDays(today, toMonday);
  }
  const inDays = /^in\s+(\d{1,3})\s+days?$/.exec(p);
  if (inDays) return addDays(today, Number(inDays[1]));

  const wd = /^(?:next\s+|on\s+)?(\p{L}+)$/u.exec(p);
  // Own names only: "constructor" is a property of every object.
  const weekday = wd && Object.hasOwn(WEEKDAYS, wd[1]) ? WEEKDAYS[wd[1]] : undefined;
  if (wd && weekday !== undefined) {
    const target = weekday;
    let diff = (target - today.getDay() + 7) % 7;
    if (diff === 0 || p.startsWith('next')) diff = diff || 7;
    return addDays(today, diff);
  }

  // 24.10, 24.10.2026, 24/10, 2026-10-24
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(p);
  if (iso) return realDate(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const dm = /^(\d{1,2})([./])(\d{1,2})(?:[./](\d{2,4}))?$/.exec(p);
  if (dm) {
    // Daybook: "11/12" is month first where people write it so (the US);
    // "24.10" is always day first.
    // "2.1" and "26.1" are versions as often as days; with both parts in two digits, or a year, it is a date.
    if (dm[2] === '.' && !dm[4] && dm[3].length < 2) return undefined;
    const swap = dm[2] === '/' && monthFirst;
    const day = Number(swap ? dm[3] : dm[1]);
    const month = Number(swap ? dm[1] : dm[3]) - 1;
    if (month > 11 || day > 31) return undefined;
    let year = dm[4] ? Number(dm[4]) : today.getFullYear();
    if (year < 100) year += 2000;
    // A day the month never has is no date (it stays in the title).
    if (dm[4]) return realDate(year, month, day);
    if (!realDate(2024, month, day)) return undefined;
    // Not past, and on a year that has it (29 February: the next leap year).
    for (let y = year; y < year + 9; y++) {
      const d = realDate(y, month, day);
      if (d && d >= today) return d;
    }
    return undefined;
  }
  return undefined;
}

/**
 * A quick-add line of a task. A reminder needs a day to count from, and one of a task without a time (from the start
 * of its day, as the editor has it) may be past already: it then stays in the title, so nothing typed is lost unseen.
 */
export function quickParse(input: string, now = new Date()): QuickParseResult {
  const { text, found } = takeReminders(` ${input.trim()} `);
  const parsed = found.length ? parseLine(text, now) : undefined;
  if (!parsed?.due) return parseLine(input, now);
  const ahead = (minutes: number) => parsed.timed || parsed.due!.getTime() - minutes * 60000 > now.getTime();
  const alarms = found.filter((r) => ahead(r.minutes)).map((r) => r.minutes);
  const left = found.filter((r) => !ahead(r.minutes)).map((r) => r.written);
  return { ...parsed, title: [parsed.title, ...left].join(' '), ...(alarms.length ? { alarms } : {}) };
}

function parseLine(input: string, now: Date): QuickParseResult {
  let title = input.trim();
  let priority: number | undefined;

  const bang = /\s*(!{1,3})$/.exec(title);
  if (bang) {
    priority = bang[1].length === 3 ? 1 : bang[1].length === 2 ? 1 : 5;
    title = title.slice(0, bang.index).trim();
  }

  const words = title.split(/\s+/);
  // Try the longest trailing phrase first (up to 4 words), then leading.
  for (let n = Math.min(4, words.length - 1); n >= 1; n--) {
    const due = matchDate(words.slice(-n).join(' '), now);
    if (due) return { title: words.slice(0, -n).join(' '), due, priority };
  }
  // The same with a time after it; a time alone says no day and stays in the title.
  for (let k = Math.min(3, words.length - 2); k >= 1; k--) {
    const time = matchTime(words.slice(-k).join(' '));
    if (!time) continue;
    for (let n = Math.min(4, words.length - k - 1); n >= 1; n--) {
      const day = matchDate(words.slice(-n - k, -k).join(' '), now);
      if (day) return { title: words.slice(0, -n - k).join(' '), due: new Date(day.getFullYear(), day.getMonth(), day.getDate(), time.h, time.m), timed: true, priority };
    }
  }
  for (let n = Math.min(4, words.length - 1); n >= 1; n--) {
    const due = matchDate(words.slice(0, n).join(' '), now);
    if (due) return { title: words.slice(n).join(' '), due, priority };
  }
  return { title, priority };
}
