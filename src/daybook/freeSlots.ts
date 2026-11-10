// Daybook: free time for a task. Given what the calendars have on, finds the
// next gaps of a given length inside the working hours of today and tomorrow.
// Pure: the caller passes the time and the busy blocks.
import type { Occurrence } from '@/lib/ical/types';

export interface BusyBlock {
  start: Date;
  end: Date;
}

export interface FreeSlot {
  start: Date;
  end: Date;
}

export interface FreeSlotOptions {
  /** The present: nothing earlier is offered, and today's slots start at the next quarter hour. */
  now: Date;
  /** Length of the slot in minutes. */
  minutes: number;
  /** Working hours: the first hour of the day (0-23) and the hour it ends (1-24). */
  dayStartHour: number;
  dayEndHour: number;
  /** What is on. All-day events do not belong here (see `busyFrom`). */
  busy: readonly BusyBlock[];
  /** Days to look at, counted from today. Default 2 (today and tomorrow). */
  days?: number;
  /** At most this many slots. Default 4. */
  limit?: number;
  /** At most this many in one gap, so that a free day does not give four slots in a row. Default 2. */
  perGap?: number;
}

const MINUTE = 60000;
/** Slots start on a quarter hour (counted on the clock, which is the same in every zone with whole quarter-hour offsets). */
const STEP_MS = 15 * MINUTE;
/** The second slot in a long gap starts this long after the first one ends. */
const SPREAD_MS = 60 * MINUTE;

const roundUp = (ms: number) => Math.ceil(ms / STEP_MS) * STEP_MS;

/** The hours of working time as numbers that make sense: start 0-23, end after the start and at most 24. */
export function workingHours(startHour: number, endHour: number): { start: number; end: number } {
  const start = Number.isFinite(startHour) ? Math.min(23, Math.max(0, Math.floor(startHour))) : 7;
  let end = Number.isFinite(endHour) ? Math.min(24, Math.max(1, Math.floor(endHour))) : 18;
  if (end <= start) end = Math.min(24, start + 1);
  return { start, end };
}

/**
 * The next free slots of `minutes` within working hours, earliest first.
 * Windows are local-day wall clock (so a day with a clock change keeps its
 * hours); the length of a slot is real time. Overlapping busy blocks are
 * merged; a block that only touches a slot does not block it.
 */
export function freeSlots(options: FreeSlotOptions): FreeSlot[] {
  const { now, busy } = options;
  const minutes = Math.max(5, Math.floor(options.minutes) || 30);
  const days = Math.max(1, Math.min(14, options.days ?? 2));
  const limit = Math.max(1, options.limit ?? 4);
  const perGap = Math.max(1, options.perGap ?? 2);
  const { start: fromHour, end: toHour } = workingHours(options.dayStartHour, options.dayEndHour);
  const length = minutes * MINUTE;
  const blocks = busy
    .map((b) => [b.start.getTime(), b.end.getTime()] as const)
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .sort((a, b) => a[0] - b[0]);
  const out: FreeSlot[] = [];

  for (let d = 0; d < days && out.length < limit; d++) {
    // `new Date(y, m, d + n, h)` is the wall clock of that day, whatever its length.
    const windowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, fromHour).getTime();
    const windowEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, toHour).getTime();
    let cursor = Math.max(windowStart, d === 0 ? now.getTime() : windowStart);
    // Gaps between the blocks that fall in the window.
    const gaps: [number, number][] = [];
    for (const [s, e] of blocks) {
      if (e <= cursor) continue;
      if (s >= windowEnd) break;
      if (s > cursor) gaps.push([cursor, Math.min(s, windowEnd)]);
      cursor = Math.max(cursor, e);
      if (cursor >= windowEnd) break;
    }
    if (cursor < windowEnd) gaps.push([cursor, windowEnd]);

    for (const [gapStart, gapEnd] of gaps) {
      let at = roundUp(gapStart);
      let taken = 0;
      while (at + length <= gapEnd && taken < perGap && out.length < limit) {
        out.push({ start: new Date(at), end: new Date(at + length) });
        taken += 1;
        at = roundUp(at + length + SPREAD_MS);
      }
    }
  }
  return out;
}

/** The blocks that count as busy: timed events that are not all-day, free ("transparent"), cancelled or declined. */
export function busyFrom(occurrences: readonly Occurrence[]): BusyBlock[] {
  return occurrences
    .filter((o) => !o.allDay && o.busy && o.status !== 'CANCELLED' && o.selfStatus !== 'DECLINED')
    .map((o) => ({ start: o.start, end: o.end }));
}
