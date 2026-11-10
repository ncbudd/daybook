// Daybook: "go to date" (ENH-3). A typed date such as "dec 12", "next fri",
// "3/14/27", "2027-03-14", "tomorrow" or "dec 2027" becomes a day to show.
// The reading of the words is quick add's (daybook/quickEvent.ts).
import { parseDateOnly } from '@/daybook/quickEvent';

const MONTH_INDEX: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

const realDate = (y: number, m: number, d: number): Date | null => {
  const date = new Date(y, m, d);
  return date.getFullYear() === y && date.getMonth() === m && date.getDate() === d ? date : null;
};

/** The day a typed date means (midnight), or null when it is not one. `now` decides what "fri" and "dec 12" are the next of. */
export function parseJumpDate(input: string, now = new Date()): Date | null {
  const text = input
    .trim()
    .replace(/^(?:go\s?to|jump\s?to|show)\s+/i, '')
    .replace(/\s+/g, ' ');
  if (!text) return null;

  // 2027-03-14 (ISO), which quick add does not read.
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (iso) return realDate(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));

  // "dec 2027", "december 2027": the first of that month.
  const month = /^([a-z]{3,9})\.?,? (\d{4})$/i.exec(text);
  if (month) {
    const m = MONTH_INDEX[month[1].toLowerCase().slice(0, 3)];
    const named = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/i.test(month[1]);
    if (m !== undefined && named) return new Date(Number(month[2]), m, 1);
  }

  const date = parseDateOnly(text, now);
  return date && new Date(date.getFullYear(), date.getMonth(), date.getDate());
}
