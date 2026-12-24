// Public holidays, computed on the device from each country's rules, so a
// holiday calendar needs no feed and no request to a third party.
//
// Only nationwide holidays are listed; regional ones (German states, Spanish
// communities, Canadian provinces, ...) are left out.

type Name = string;

interface RuleBase {
  name: Name;
  /** First and last year the holiday exists. */
  from?: number;
  to?: number;
  /**
   * What happens when the day falls on a weekend: 'next' adds a substitute on
   * the next free weekday (UK), 'nearest' on the Friday before or the Monday
   * after (US federal holidays).
   */
  observed?: 'next' | 'nearest';
}

type Rule = RuleBase &
  (
    | { date: [month: number, day: number] }
    /** Days after Easter Sunday (negative: before). */
    | { easter: number }
    /** The n-th (or with -1 the last) given weekday of a month; 0 = Sunday. */
    | { nth: [n: number, weekday: number, month: number] }
    | { on: (year: number) => Date }
  );

export interface HolidayCountry {
  code: string;
  name: Name;
  rules: Rule[];
}

export interface Holiday {
  date: Date;
  name: Name;
}

const NEW_YEAR = "New Year's Day";
const EPIPHANY = 'Epiphany';
const MAUNDY_THURSDAY = 'Maundy Thursday';
const GOOD_FRIDAY = 'Good Friday';
const EASTER_SUNDAY = 'Easter Sunday';
const EASTER_MONDAY = 'Easter Monday';
const LABOUR_DAY = 'Labour Day';
const ASCENSION = 'Ascension Day';
const WHIT_SUNDAY = 'Whit Sunday';
const WHIT_MONDAY = 'Whit Monday';
const CORPUS_CHRISTI = 'Corpus Christi';
const ASSUMPTION = 'Assumption of Mary';
const ALL_SAINTS = "All Saints' Day";
const IMMACULATE = 'Immaculate Conception';
const CHRISTMAS_EVE = 'Christmas Eve';
const CHRISTMAS = 'Christmas Day';
const SECOND_CHRISTMAS = 'Second Day of Christmas';
const ST_STEPHEN = "St. Stephen's Day";
const BOXING_DAY = 'Boxing Day';
const VICTORY_DAY = 'Victory Day';
const ARMISTICE = 'Armistice Day';
const MIDSUMMER = 'Midsummer Day';

const EASTER: Rule[] = [
  { name: EASTER_SUNDAY, easter: 0 },
  { name: EASTER_MONDAY, easter: 1 },
];

/** The Saturday in the week starting at the given date. */
const saturdayFrom = (month: number, day: number) => (year: number) => {
  const d = new Date(year, month - 1, day);
  d.setDate(day + ((6 - d.getDay() + 7) % 7));
  return d;
};

export const HOLIDAY_COUNTRIES: HolidayCountry[] = [
  {
    code: 'PL',
    name: 'Poland',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: EPIPHANY, date: [1, 6] },
      ...EASTER,
      { name: LABOUR_DAY, date: [5, 1] },
      { name: 'Constitution Day', date: [5, 3] },
      { name: WHIT_SUNDAY, easter: 49 },
      { name: CORPUS_CHRISTI, easter: 60 },
      { name: ASSUMPTION, date: [8, 15] },
      { name: ALL_SAINTS, date: [11, 1] },
      { name: 'Independence Day', date: [11, 11] },
      { name: CHRISTMAS_EVE, date: [12, 24], from: 2025 },
      { name: CHRISTMAS, date: [12, 25] },
      { name: SECOND_CHRISTMAS, date: [12, 26] },
    ],
  },
  {
    code: 'US',
    name: 'United States',
    rules: [
      { name: NEW_YEAR, date: [1, 1], observed: 'nearest' },
      { name: 'Martin Luther King Jr. Day', nth: [3, 1, 1] },
      { name: "Presidents' Day", nth: [3, 1, 2] },
      { name: 'Memorial Day', nth: [-1, 1, 5] },
      { name: 'Juneteenth', date: [6, 19], from: 2021, observed: 'nearest' },
      { name: 'Independence Day', date: [7, 4], observed: 'nearest' },
      { name: 'Labor Day', nth: [1, 1, 9] },
      { name: 'Columbus Day', nth: [2, 1, 10] },
      { name: 'Veterans Day', date: [11, 11], observed: 'nearest' },
      { name: 'Thanksgiving Day', nth: [4, 4, 11] },
      { name: CHRISTMAS, date: [12, 25], observed: 'nearest' },
    ],
  },
  {
    code: 'GB',
    name: 'United Kingdom (England & Wales)',
    rules: [
      { name: NEW_YEAR, date: [1, 1], observed: 'next' },
      { name: GOOD_FRIDAY, easter: -2 },
      { name: EASTER_MONDAY, easter: 1 },
      { name: 'Early May bank holiday', nth: [1, 1, 5] },
      { name: 'Spring bank holiday', nth: [-1, 1, 5] },
      { name: 'Summer bank holiday', nth: [-1, 1, 8] },
      { name: CHRISTMAS, date: [12, 25], observed: 'next' },
      { name: BOXING_DAY, date: [12, 26], observed: 'next' },
    ],
  },
  {
    code: 'DE',
    name: 'Germany',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: GOOD_FRIDAY, easter: -2 },
      { name: EASTER_MONDAY, easter: 1 },
      { name: LABOUR_DAY, date: [5, 1] },
      { name: ASCENSION, easter: 39 },
      { name: WHIT_MONDAY, easter: 50 },
      { name: 'German Unity Day', date: [10, 3] },
      { name: CHRISTMAS, date: [12, 25] },
      { name: SECOND_CHRISTMAS, date: [12, 26] },
    ],
  },
  {
    code: 'FR',
    name: 'France',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: EASTER_MONDAY, easter: 1 },
      { name: LABOUR_DAY, date: [5, 1] },
      { name: 'Victory in Europe Day', date: [5, 8] },
      { name: ASCENSION, easter: 39 },
      { name: WHIT_MONDAY, easter: 50 },
      { name: 'Bastille Day', date: [7, 14] },
      { name: ASSUMPTION, date: [8, 15] },
      { name: ALL_SAINTS, date: [11, 1] },
      { name: ARMISTICE, date: [11, 11] },
      { name: CHRISTMAS, date: [12, 25] },
    ],
  },
  {
    code: 'ES',
    name: 'Spain',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: EPIPHANY, date: [1, 6] },
      { name: GOOD_FRIDAY, easter: -2 },
      { name: LABOUR_DAY, date: [5, 1] },
      { name: ASSUMPTION, date: [8, 15] },
      { name: 'National Day of Spain', date: [10, 12] },
      { name: ALL_SAINTS, date: [11, 1] },
      { name: 'Constitution Day', date: [12, 6] },
      { name: IMMACULATE, date: [12, 8] },
      { name: CHRISTMAS, date: [12, 25] },
    ],
  },
  {
    code: 'IT',
    name: 'Italy',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: EPIPHANY, date: [1, 6] },
      ...EASTER,
      { name: 'Liberation Day', date: [4, 25] },
      { name: LABOUR_DAY, date: [5, 1] },
      { name: 'Republic Day', date: [6, 2] },
      { name: ASSUMPTION, date: [8, 15] },
      { name: 'Feast of St. Francis of Assisi', date: [10, 4], from: 2026 },
      { name: ALL_SAINTS, date: [11, 1] },
      { name: IMMACULATE, date: [12, 8] },
      { name: CHRISTMAS, date: [12, 25] },
      { name: ST_STEPHEN, date: [12, 26] },
    ],
  },
  {
    code: 'NL',
    name: 'Netherlands',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: GOOD_FRIDAY, easter: -2 },
      ...EASTER,
      // Celebrated a day early when the 27th is a Sunday.
      { name: "King's Day", on: (y) => new Date(y, 3, new Date(y, 3, 27).getDay() === 0 ? 26 : 27) },
      { name: 'Liberation Day', date: [5, 5] },
      { name: ASCENSION, easter: 39 },
      { name: WHIT_SUNDAY, easter: 49 },
      { name: WHIT_MONDAY, easter: 50 },
      { name: CHRISTMAS, date: [12, 25] },
      { name: SECOND_CHRISTMAS, date: [12, 26] },
    ],
  },
  {
    code: 'BE',
    name: 'Belgium',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: EASTER_MONDAY, easter: 1 },
      { name: LABOUR_DAY, date: [5, 1] },
      { name: ASCENSION, easter: 39 },
      { name: WHIT_MONDAY, easter: 50 },
      { name: 'Belgian National Day', date: [7, 21] },
      { name: ASSUMPTION, date: [8, 15] },
      { name: ALL_SAINTS, date: [11, 1] },
      { name: ARMISTICE, date: [11, 11] },
      { name: CHRISTMAS, date: [12, 25] },
    ],
  },
  {
    code: 'AT',
    name: 'Austria',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: EPIPHANY, date: [1, 6] },
      { name: EASTER_MONDAY, easter: 1 },
      { name: LABOUR_DAY, date: [5, 1] },
      { name: ASCENSION, easter: 39 },
      { name: WHIT_MONDAY, easter: 50 },
      { name: CORPUS_CHRISTI, easter: 60 },
      { name: ASSUMPTION, date: [8, 15] },
      { name: 'Austrian National Day', date: [10, 26] },
      { name: ALL_SAINTS, date: [11, 1] },
      { name: IMMACULATE, date: [12, 8] },
      { name: CHRISTMAS, date: [12, 25] },
      { name: ST_STEPHEN, date: [12, 26] },
    ],
  },
  {
    code: 'CZ',
    name: 'Czechia',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: GOOD_FRIDAY, easter: -2 },
      { name: EASTER_MONDAY, easter: 1 },
      { name: LABOUR_DAY, date: [5, 1] },
      { name: VICTORY_DAY, date: [5, 8] },
      { name: 'Saints Cyril and Methodius Day', date: [7, 5] },
      { name: 'Jan Hus Day', date: [7, 6] },
      { name: 'Czech Statehood Day', date: [9, 28] },
      { name: 'Independent Czechoslovak State Day', date: [10, 28] },
      { name: 'Struggle for Freedom and Democracy Day', date: [11, 17] },
      { name: CHRISTMAS_EVE, date: [12, 24] },
      { name: CHRISTMAS, date: [12, 25] },
      { name: ST_STEPHEN, date: [12, 26] },
    ],
  },
  {
    code: 'IE',
    name: 'Ireland',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      {
        // The first Monday of February, or the 1st itself when it is a Friday.
        name: "St. Brigid's Day",
        from: 2023,
        on: (y) => (new Date(y, 1, 1).getDay() === 5 ? new Date(y, 1, 1) : nthWeekday(y, 2, 1, 1)),
      },
      { name: "St. Patrick's Day", date: [3, 17] },
      { name: EASTER_MONDAY, easter: 1 },
      { name: 'May bank holiday', nth: [1, 1, 5] },
      { name: 'June bank holiday', nth: [1, 1, 6] },
      { name: 'August bank holiday', nth: [1, 1, 8] },
      { name: 'October bank holiday', nth: [-1, 1, 10] },
      { name: CHRISTMAS, date: [12, 25] },
      { name: ST_STEPHEN, date: [12, 26] },
    ],
  },
  {
    code: 'PT',
    name: 'Portugal',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: GOOD_FRIDAY, easter: -2 },
      { name: EASTER_SUNDAY, easter: 0 },
      { name: 'Freedom Day', date: [4, 25] },
      { name: LABOUR_DAY, date: [5, 1] },
      { name: CORPUS_CHRISTI, easter: 60 },
      { name: 'Portugal Day', date: [6, 10] },
      { name: ASSUMPTION, date: [8, 15] },
      { name: 'Republic Day', date: [10, 5] },
      { name: ALL_SAINTS, date: [11, 1] },
      { name: 'Restoration of Independence', date: [12, 1] },
      { name: IMMACULATE, date: [12, 8] },
      { name: CHRISTMAS, date: [12, 25] },
    ],
  },
  {
    code: 'SE',
    name: 'Sweden',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: EPIPHANY, date: [1, 6] },
      { name: GOOD_FRIDAY, easter: -2 },
      ...EASTER,
      { name: LABOUR_DAY, date: [5, 1] },
      { name: ASCENSION, easter: 39 },
      { name: WHIT_SUNDAY, easter: 49 },
      { name: 'National Day of Sweden', date: [6, 6] },
      { name: MIDSUMMER, on: saturdayFrom(6, 20) },
      { name: ALL_SAINTS, on: saturdayFrom(10, 31) },
      { name: CHRISTMAS, date: [12, 25] },
      { name: SECOND_CHRISTMAS, date: [12, 26] },
    ],
  },
  {
    code: 'NO',
    name: 'Norway',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: MAUNDY_THURSDAY, easter: -3 },
      { name: GOOD_FRIDAY, easter: -2 },
      ...EASTER,
      { name: LABOUR_DAY, date: [5, 1] },
      { name: 'Constitution Day', date: [5, 17] },
      { name: ASCENSION, easter: 39 },
      { name: WHIT_SUNDAY, easter: 49 },
      { name: WHIT_MONDAY, easter: 50 },
      { name: CHRISTMAS, date: [12, 25] },
      { name: SECOND_CHRISTMAS, date: [12, 26] },
    ],
  },
  {
    code: 'DK',
    name: 'Denmark',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: MAUNDY_THURSDAY, easter: -3 },
      { name: GOOD_FRIDAY, easter: -2 },
      ...EASTER,
      { name: 'Great Prayer Day', easter: 26, to: 2023 },
      { name: ASCENSION, easter: 39 },
      { name: WHIT_SUNDAY, easter: 49 },
      { name: WHIT_MONDAY, easter: 50 },
      { name: CHRISTMAS, date: [12, 25] },
      { name: SECOND_CHRISTMAS, date: [12, 26] },
    ],
  },
  {
    code: 'FI',
    name: 'Finland',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: EPIPHANY, date: [1, 6] },
      { name: GOOD_FRIDAY, easter: -2 },
      ...EASTER,
      { name: LABOUR_DAY, date: [5, 1] },
      { name: ASCENSION, easter: 39 },
      { name: WHIT_SUNDAY, easter: 49 },
      { name: MIDSUMMER, on: saturdayFrom(6, 20) },
      { name: ALL_SAINTS, on: saturdayFrom(10, 31) },
      { name: 'Independence Day', date: [12, 6] },
      { name: CHRISTMAS, date: [12, 25] },
      { name: ST_STEPHEN, date: [12, 26] },
    ],
  },
  {
    code: 'CA',
    name: 'Canada',
    rules: [
      { name: NEW_YEAR, date: [1, 1] },
      { name: GOOD_FRIDAY, easter: -2 },
      {
        // The Monday before 25 May.
        name: 'Victoria Day',
        on: (y) => {
          const d = new Date(y, 4, 24);
          d.setDate(24 - ((d.getDay() + 6) % 7));
          return d;
        },
      },
      { name: 'Canada Day', date: [7, 1] },
      { name: LABOUR_DAY, nth: [1, 1, 9] },
      { name: 'National Day for Truth and Reconciliation', date: [9, 30], from: 2021 },
      { name: 'Thanksgiving', nth: [2, 1, 10] },
      { name: 'Remembrance Day', date: [11, 11] },
      { name: CHRISTMAS, date: [12, 25] },
      { name: BOXING_DAY, date: [12, 26] },
    ],
  },
  {
    code: 'AU',
    name: 'Australia',
    rules: [
      { name: NEW_YEAR, date: [1, 1], observed: 'next' },
      { name: 'Australia Day', date: [1, 26], observed: 'next' },
      { name: GOOD_FRIDAY, easter: -2 },
      { name: EASTER_MONDAY, easter: 1 },
      { name: 'Anzac Day', date: [4, 25] },
      { name: CHRISTMAS, date: [12, 25], observed: 'next' },
      { name: BOXING_DAY, date: [12, 26], observed: 'next' },
    ],
  },
];

/** Easter Sunday in the Gregorian calendar (anonymous Gregorian algorithm). */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

/** The n-th weekday of a month (1-based month); n = -1 is the last one. */
function nthWeekday(year: number, month: number, weekday: number, nth: number): Date {
  if (nth > 0) {
    const first = new Date(year, month - 1, 1);
    return new Date(year, month - 1, 1 + ((weekday - first.getDay() + 7) % 7) + (nth - 1) * 7);
  }
  const last = new Date(year, month, 0);
  return new Date(year, month - 1, last.getDate() - ((last.getDay() - weekday + 7) % 7) + (nth + 1) * 7);
}

function ruleDate(rule: Rule, year: number): Date {
  if ('date' in rule) return new Date(year, rule.date[0] - 1, rule.date[1]);
  if ('easter' in rule) {
    const e = easterSunday(year);
    return new Date(year, e.getMonth(), e.getDate() + rule.easter);
  }
  if ('nth' in rule) return nthWeekday(year, rule.nth[2], rule.nth[1], rule.nth[0]);
  return rule.on(year);
}

const dayKey = (d: Date) => d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();

export function holidayCountry(code: string): HolidayCountry | undefined {
  return HOLIDAY_COUNTRIES.find((c) => c.code === code);
}

/**
 * A country's holidays for one year, in date order. A substitute day can
 * fall just outside the year (1 January on a Saturday is observed on
 * 31 December in the US).
 */
export function holidaysIn(code: string, year: number): Holiday[] {
  const country = holidayCountry(code);
  if (!country) return [];
  const rules = country.rules.filter((r) => year >= (r.from ?? -Infinity) && year <= (r.to ?? Infinity));
  const out: Holiday[] = rules.map((r) => ({ date: ruleDate(r, year), name: r.name }));
  const taken = new Set(out.map((h) => dayKey(h.date)));

  rules.forEach((rule, i) => {
    const day = out[i].date.getDay();
    if (!rule.observed || (day !== 0 && day !== 6)) return;
    const date = new Date(out[i].date);
    if (rule.observed === 'nearest') date.setDate(date.getDate() + (day === 6 ? -1 : 1));
    else {
      // The next weekday that is not a holiday (or another substitute) itself.
      do date.setDate(date.getDate() + 1);
      while (date.getDay() === 0 || date.getDay() === 6 || taken.has(dayKey(date)));
    }
    taken.add(dayKey(date));
    const suffix = rule.observed === 'nearest' ? 'observed' : 'substitute day';
    out.push({ date, name: `${rule.name} (${suffix})` });
  });
  return out.sort((a, b) => a.date.getTime() - b.date.getTime());
}
