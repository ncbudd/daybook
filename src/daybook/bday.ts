// Daybook: the BDAY property of a vCard. Contacts apps write it in several
// shapes, with or without a year, and some use a placeholder year when the
// real one is not known.
export interface Birthday {
  month: number;
  day: number;
  /** The year of birth; none when the card has none or only a placeholder. */
  year?: number;
}

/** Years that stand for "no year": Apple's 1604 and the 0000/0001 of vCard 4's omitted year, and anything not plausible. */
const PLACEHOLDER_YEARS = new Set([0, 1, 1604]);
const MIN_YEAR = 1000;

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * A BDAY value as month, day and the year if known. Reads
 * `1990-05-12`, `19900512`, `--0512`, `--05-12`, `1990-05-12T00:00:00Z`,
 * `19900512T000000`, and a placeholder year (`1604-05-12`, `0000-05-12`) as
 * no year. `params` is the property's parameter text (`X-APPLE-OMIT-YEAR=1604`):
 * a year it names is a placeholder too. Anything else is undefined.
 */
export function parseBday(value: string, params = ''): Birthday | undefined {
  // The time part and zone are of no use: a birthday is a day.
  const date = value.trim().split(/[Tt\s]/)[0];
  let year: number | undefined;
  let month: number;
  let day: number;
  let m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(date);
  if (m) {
    year = Number(m[1]);
    month = Number(m[2]);
    day = Number(m[3]);
  } else {
    m = /^--(\d{2})-?(\d{2})$/.exec(date);
    if (!m) return undefined;
    month = Number(m[1]);
    day = Number(m[2]);
  }
  if (month < 1 || month > 12 || day < 1 || day > DAYS_IN_MONTH[month - 1]) return undefined;
  const omit = /X-APPLE-OMIT-YEAR=(\d{1,4})/i.exec(params);
  if (year !== undefined && (PLACEHOLDER_YEARS.has(year) || year < MIN_YEAR || (omit && Number(omit[1]) === year) || year > new Date().getFullYear() + 1)) year = undefined;
  return { month, day, ...(year !== undefined ? { year } : {}) };
}
