// Pure helpers for the paper layout: which days an event touches, how a day's
// items are ordered, and how times and calendar lists are prepared for print.
import { addDays, isWeekend, startOfDay } from 'date-fns';
import { daysInRange, isSameDay, viewRange, type Range, type WeekStart } from '@/lib/date';
import { tasksInRange } from '@/lib/ical/tasks';
import type { Occurrence, Task } from '@/lib/ical/types';
import type { Formatter } from '@/hooks/useFormat';
import type { TFunction } from '@/i18n';
import type { Calendar } from '@/store/data';
import type { ViewType } from '@/store/settings';

export type PrintItem = { kind: 'event'; occ: Occurrence } | { kind: 'task'; task: Task };

export type PageOrientation = 'landscape' | 'portrait';

/** Landscape for grids and tables, portrait for reading lists. */
export function pageOrientation(view: ViewType): PageOrientation {
  return view === 'day' || view === 'agenda' ? 'portrait' : 'landscape';
}

/** Local YYYY-MM-DD key so days stay distinct and sortable across clock changes. */
export function dayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** The range a view covers around `date`, matching the on-screen views. */
export function printRange(view: ViewType, date: Date, weekStartsOn: WeekStart, customDays: number): Range {
  return viewRange(view, date, weekStartsOn, customDays);
}

/** The days shown as columns or cells; hides weekends in week view when turned off. */
export function printDays(view: ViewType, date: Date, weekStartsOn: WeekStart, showWeekends: boolean, customDays: number): Date[] {
  const all = daysInRange(viewRange(view, date, weekStartsOn, customDays));
  return view === 'week' && !showWeekends ? all.filter((d) => !isWeekend(d)) : all;
}

/** The start of each week row in a month range. */
export function monthWeeks(range: Range): Date[] {
  const out: Date[] = [];
  for (let d = startOfDay(range.start); d < range.end; d = addDays(d, 7)) out.push(d);
  return out;
}

/**
 * Every local calendar day inside `range` that `[start, end)` touches.
 * Steps by local calendar date rather than 24 h in milliseconds so 23-hour
 * and 25-hour clock-change days are never skipped or repeated.
 */
export function daysTouched(start: Date, end: Date, range: Range): Date[] {
  const rangeStart = range.start.getTime();
  const rangeEnd = range.end.getTime();
  if (end.getTime() <= start.getTime()) {
    const at = start.getTime();
    return at >= rangeStart && at < rangeEnd ? [startOfDay(start)] : [];
  }
  if (end.getTime() <= rangeStart || start.getTime() >= rangeEnd) return [];

  const first = start.getTime() < rangeStart ? startOfDay(range.start) : startOfDay(start);
  const limit = Math.min(end.getTime(), rangeEnd);
  const out: Date[] = [];
  let guard = 0;
  for (let d = first; d.getTime() < limit && guard++ < 4000; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    out.push(d);
  }
  return out;
}

/** Whether an event prints as an all-day / continuing bar on `day` in month cells. */
export function isAllDayOn(occ: Occurrence, day: Date): boolean {
  return occ.allDay || occ.start.getTime() < startOfDay(day).getTime();
}

/**
 * One day's items in print order: all-day events and events continuing from an
 * earlier day first, then all-day tasks, then timed events and timed tasks by
 * timestamp (events before tasks on a tie; equal items keep their input order).
 */
export function sortDayItems(items: readonly PrintItem[], day: Date): PrintItem[] {
  const dayStart = startOfDay(day).getTime();
  const rank = (item: PrintItem): [number, number, number] => {
    if (item.kind === 'task') {
      return item.task.dueAllDay || !item.task.due ? [0, 1, 0] : [1, item.task.due.getTime(), 1];
    }
    const start = item.occ.start.getTime();
    return item.occ.allDay || start < dayStart ? [0, 0, start] : [1, start, 0];
  };
  return items
    .map((item, i) => ({ item, i, r: rank(item) }))
    .sort((a, b) => a.r[0] - b.r[0] || a.r[1] - b.r[1] || a.r[2] - b.r[2] || a.i - b.i)
    .map((x) => x.item);
}

/**
 * Groups events (on every day they touch) and due tasks by local day key,
 * each day sorted with `sortDayItems`.
 */
export function groupByDay(
  occurrences: readonly Occurrence[],
  tasks: readonly Task[],
  range: Range,
  opts: { showTasks: boolean; showCompletedTasks: boolean; now?: Date },
): Map<string, PrintItem[]> {
  const raw = new Map<string, { day: Date; items: PrintItem[] }>();
  const push = (day: Date, item: PrintItem) => {
    const k = dayKey(day);
    let bucket = raw.get(k);
    if (!bucket) {
      bucket = { day, items: [] };
      raw.set(k, bucket);
    }
    bucket.items.push(item);
  };

  for (const occ of occurrences) {
    for (const d of daysTouched(occ.start, occ.end, range)) {
      push(d, { kind: 'event', occ });
    }
  }

  if (opts.showTasks) {
    for (const task of tasksInRange(tasks, range.start, range.end, opts.showCompletedTasks, opts.now)) {
      if (!task.due) continue;
      const d = startOfDay(task.due);
      if (d < range.end && addDays(d, 1) > range.start) push(d, { kind: 'task', task });
    }
  }

  const out = new Map<string, PrintItem[]>();
  for (const [k, { day, items }] of raw) {
    out.set(k, sortDayItems(items, day));
  }
  return out;
}

/** Local day keys in `range` that have at least one event (for the year overview). */
export function eventDayKeys(occurrences: readonly Occurrence[], range: Range): Set<string> {
  const out = new Set<string>();
  for (const occ of occurrences) {
    for (const d of daysTouched(occ.start, occ.end, range)) out.add(dayKey(d));
  }
  return out;
}

/** Calendars whose items can appear on the printed page. */
export function shownCalendars(calendars: readonly Calendar[], showTasksInCalendar: boolean): Calendar[] {
  return calendars.filter((c) => c.visible && (c.components.includes('VEVENT') || (showTasksInCalendar && c.components.includes('VTODO'))));
}

/**
 * Formats an item's time label on `day`.
 * - `'short'`: month cells (start time only for timed items, blank for all-day).
 * - `'range'`: week, N-day, day and agenda views (full range, or boundary on multi-day).
 */
export function formatItemTime(item: PrintItem, day: Date, fmt: Formatter, t: TFunction, mode: 'short' | 'range'): string {
  if (item.kind === 'task') {
    return item.task.dueAllDay || !item.task.due ? '' : fmt.time(item.task.due);
  }
  const { occ } = item;
  const dayStart = startOfDay(day).getTime();
  const nextDayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
  const multiDay = occ.end.getTime() > occ.start.getTime() && !isSameDay(occ.start, new Date(occ.end.getTime() - 1));

  if (mode === 'short') {
    if (occ.allDay) return '';
    if (occ.start.getTime() < dayStart) {
      return occ.end.getTime() < nextDayStart ? `– ${fmt.time(occ.end)}` : '';
    }
    return fmt.time(occ.start);
  }

  if (occ.allDay) return t('grid.allDay');
  if (multiDay) {
    if (isSameDay(occ.start, day)) return `${fmt.time(occ.start)} –`;
    if (isSameDay(new Date(occ.end.getTime() - 1), day)) return `– ${fmt.time(occ.end)}`;
    return t('grid.allDay');
  }
  if (occ.end.getTime() <= occ.start.getTime()) return fmt.time(occ.start);
  return fmt.timeRange(occ.start, occ.end);
}
