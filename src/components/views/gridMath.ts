// Pure date math of the time grid, kept out of the component so it can be tested at the edges of a day.
import { roundToStep, wallMinutes } from '@/lib/date';

/**
 * Where an event dragged by its middle starts: the pointer's minute minus the
 * grab offset, snapped, and kept inside its day. The pointer is clamped to
 * the grid already, but the offset is taken off afterwards; without this a
 * drop near the top lands on 23:30 of the day before.
 */
export function dragStartMinute(cellMin: number, grabOffsetMin: number, snap = 15): number {
  return Math.max(0, Math.min(1440 - snap, roundToStep(cellMin - grabOffsetMin, snap)));
}

/** The top and bottom of a span in wall-clock minutes of `day` (as the chips are laid out), the bottom capped at the day's end. */
export function wallSpan(start: Date, end: Date, day: Date): { top: number; bottom: number } {
  return { top: wallMinutes(start, day), bottom: Math.min(1440, wallMinutes(end, day)) };
}

/** The label of an hour row of the secondary time zone: a half-hour zone shows "17:30" / "5:30 PM" instead of the hour alone. */
export function secondaryHourLabel(fmt: { hourLabel: (hour: number) => string; time: (d: Date) => string }, p: { hour: number; minute: number }): string {
  return p.minute ? fmt.time(new Date(2000, 0, 1, p.hour, p.minute)) : fmt.hourLabel(p.hour);
}
