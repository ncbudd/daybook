// Date helpers for views and formatting.
import {
  addDays,
  addMonths,
  addWeeks,
  addYears,
  differenceInCalendarDays,
  endOfMonth,
  endOfWeek,
  getISOWeek,
  startOfDay,
  startOfMonth,
  startOfWeek,
  startOfYear,
} from 'date-fns';
import type { ViewType } from '@/store/settings';

export type WeekStart = 0 | 1 | 6;

export interface Range {
  start: Date;
  end: Date;
}

/** The days `view` shows around `date`. A week is seven days on every screen. */
export function viewRange(view: ViewType, date: Date, weekStartsOn: WeekStart, customDays = 4): Range {
  switch (view) {
    case 'day':
      return { start: startOfDay(date), end: addDays(startOfDay(date), 1) };
    case 'days':
      return { start: startOfDay(date), end: addDays(startOfDay(date), customDays) };
    case 'month': {
      const start = startOfWeek(startOfMonth(date), { weekStartsOn });
      const end = addDays(endOfWeek(endOfMonth(date), { weekStartsOn }), 1);
      return { start: startOfDay(start), end: startOfDay(end) };
    }
    case 'year':
      return { start: startOfYear(date), end: addYears(startOfYear(date), 1) };
    case 'agenda':
      return { start: startOfDay(date), end: addDays(startOfDay(date), 60) };
    case 'week':
    default: {
      const start = startOfWeek(date, { weekStartsOn });
      return { start, end: addDays(start, 7) };
    }
  }
}

/** A date in the period before (-1) or after (1) the one `view` shows around `date`. */
export function stepDate(view: ViewType, date: Date, dir: 1 | -1, customDays = 4): Date {
  switch (view) {
    case 'day':
      return addDays(date, dir);
    case 'days':
      return addDays(date, customDays * dir);
    case 'month':
      return addMonths(date, dir);
    case 'year':
      return addYears(date, dir);
    case 'agenda':
      return addDays(date, 30 * dir);
    case 'week':
    default:
      return addWeeks(date, dir);
  }
}

export function daysInRange(range: Range): Date[] {
  const out: Date[] = [];
  for (let d = range.start; d < range.end; d = addDays(d, 1)) out.push(d);
  return out;
}

/**
 * The ISO number of the week shown from `first`, whatever day it begins on:
 * that of its Thursday, which the ISO week it shares most days with has too.
 */
export function weekNumber(first: Date): number {
  return getISOWeek(addDays(first, (4 - first.getDay() + 7) % 7));
}

/** The ISO number of the week most of these days are in: a few days shown from any day on. */
export function weekOfDays(days: readonly Date[]): number {
  return getISOWeek(days[(days.length - 1) >> 1]);
}

export function isSameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function minutesOfDay(d: Date) {
  return d.getHours() * 60 + d.getMinutes();
}

/**
 * Wall-clock minutes from midnight of `day` to `t` (negative before, above
 * 1440 after). Unlike elapsed time this stays aligned with the hour grid on
 * days when the clocks change.
 */
export function wallMinutes(t: Date, day: Date): number {
  return differenceInCalendarDays(t, day) * 1440 + minutesOfDay(t) + t.getSeconds() / 60;
}

export function setMinutesOfDay(day: Date, minutes: number): Date {
  const d = startOfDay(day);
  d.setMinutes(minutes);
  return d;
}

export function roundToStep(minutes: number, step = 15) {
  return Math.round(minutes / step) * step;
}

/** Next round half hour from now, used for new events. */
export function nextSlot(from = new Date(), step = 30): Date {
  const d = new Date(from);
  d.setSeconds(0, 0);
  const m = d.getMinutes();
  d.setMinutes(m - (m % step) + step);
  return d;
}
