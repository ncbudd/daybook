// Tiny natural-language parser for quick-add task titles (EN + PL).
// Recognises a trailing (or leading) date phrase and an optional "!" priority:
//   "Call Anna tomorrow", "Pay rent fri", "Raport jutro", "Dentist 24.10",
//   "Submit report !!" (priority high), "Buy milk next week".
import { resolveLang } from '@/i18n';
import { useSettings } from '@/store/settings';

const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0, niedziela: 0, niedzielę: 0,
  monday: 1, mon: 1, poniedziałek: 1, poniedzialek: 1,
  tuesday: 2, tue: 2, tues: 2, wtorek: 2,
  wednesday: 3, wed: 3, środa: 3, sroda: 3, środę: 3, srode: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4, czwartek: 4,
  friday: 5, fri: 5, piątek: 5, piatek: 5,
  saturday: 6, sat: 6, sobota: 6, sobotę: 6, sobote: 6,
};
/**
 * Polish abbreviations of weekdays, read only in Polish: in an English title
 * they are words or initials of their own ("Buy pt", "Sob story").
 */
const POLISH_SHORT: Record<string, number> = { niedz: 0, nd: 0, pon: 1, wt: 2, śr: 3, sr: 3, czw: 4, pt: 5, sob: 6 };

export interface QuickParseResult {
  title: string;
  due?: Date;
  priority?: number;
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

function matchDate(phrase: string, now: Date, polish: boolean): Date | undefined {
  const p = phrase.toLowerCase().trim();
  const today = startOfDay(now);
  if (['today', 'tonight', 'dziś', 'dzis', 'dzisiaj'].includes(p)) return today;
  if (['tomorrow', 'tmr', 'jutro'].includes(p)) return addDays(today, 1);
  if (['day after tomorrow', 'pojutrze'].includes(p)) return addDays(today, 2);
  if (['next week', 'w przyszłym tygodniu', 'za tydzień', 'za tydzien'].includes(p)) {
    const toMonday = (8 - today.getDay()) % 7 || 7;
    return addDays(today, toMonday);
  }
  const inDays = /^(?:in|za)\s+(\d{1,3})\s+(?:days?|dni|dzień|dzien)$/.exec(p);
  if (inDays) return addDays(today, Number(inDays[1]));

  const wd = /^(?:next\s+|on\s+|w\s+|we\s+)?(\p{L}+)$/u.exec(p);
  const weekday = wd ? (WEEKDAYS[wd[1]] ?? (polish ? POLISH_SHORT[wd[1]] : undefined)) : undefined;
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

/** `lang`: the language Polish abbreviations of weekdays are read in ('pl'); by default the app's. */
export function quickParse(input: string, now = new Date(), lang: string = resolveLang(useSettings.getState())): QuickParseResult {
  const polish = lang === 'pl';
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
    const due = matchDate(words.slice(-n).join(' '), now, polish);
    if (due) return { title: words.slice(0, -n).join(' '), due, priority };
  }
  for (let n = Math.min(4, words.length - 1); n >= 1; n--) {
    const due = matchDate(words.slice(0, n).join(' '), now, polish);
    if (due) return { title: words.slice(n).join(' '), due, priority };
  }
  return { title, priority };
}
