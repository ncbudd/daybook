// Tests run in TZ Europe/Berlin (vite.config.ts): 29 March 2026 has 23 hours, 25 October 2026 has 25.
import { describe, expect, it } from 'vitest';
import { makeFormatter } from '@/hooks/useFormat';
import { setMinutesOfDay } from '@/lib/date';
import { dragStartMinute, secondaryHourLabel, wallSpan } from './gridMath';

describe('dragStartMinute', () => {
  it('snaps the pointer minus the grab offset to 15 minutes', () => {
    expect(dragStartMinute(600, 20)).toBe(585);
    expect(dragStartMinute(600, 0)).toBe(600);
  });

  it('keeps an event grabbed in its middle and dragged to the top on its own day (never 23:30 of the day before)', () => {
    // A 2 h event grabbed 60 minutes in, the pointer at 00:30.
    const min = dragStartMinute(30, 60);
    expect(min).toBe(0);
    const day = new Date(2026, 10, 12);
    const start = setMinutesOfDay(day, min);
    expect([start.getDate(), start.getHours(), start.getMinutes()]).toEqual([12, 0, 0]);
  });

  it('keeps the start inside the day at the very bottom too (never 00:00 of the next day)', () => {
    expect(dragStartMinute(1440, 0)).toBe(1425);
    expect(dragStartMinute(1440, -30)).toBe(1425);
    const start = setMinutesOfDay(new Date(2026, 10, 12), dragStartMinute(1440, 0));
    expect([start.getDate(), start.getHours(), start.getMinutes()]).toEqual([12, 23, 45]);
  });

  it('is on the same day on the days the clocks change', () => {
    for (const day of [new Date(2026, 2, 29), new Date(2026, 9, 25)]) {
      for (const [cell, grab] of [[0, 45], [5, 120], [1440, 0]] as const) {
        const start = setMinutesOfDay(day, dragStartMinute(cell, grab));
        expect(start.getDate()).toBe(day.getDate());
      }
    }
  });
});

describe('wallSpan', () => {
  it('measures a placeholder in wall-clock minutes, as the chips are laid out', () => {
    // 29 March 2026, 04:00 to 05:00 CEST: three hours of elapsed time after midnight, but the grid's row is the fourth hour.
    const day = new Date(2026, 2, 29);
    const span = wallSpan(new Date(2026, 2, 29, 4), new Date(2026, 2, 29, 5), day);
    expect(span).toEqual({ top: 240, bottom: 300 });
  });

  it('after the longer night of the autumn change as well', () => {
    const day = new Date(2026, 9, 25);
    expect(wallSpan(new Date(2026, 9, 25, 4), new Date(2026, 9, 25, 5), day)).toEqual({ top: 240, bottom: 300 });
  });

  it('caps the bottom at the end of the day', () => {
    const day = new Date(2026, 10, 12);
    expect(wallSpan(new Date(2026, 10, 12, 23), new Date(2026, 10, 13, 2), day)).toEqual({ top: 1380, bottom: 1440 });
  });
});

describe('secondaryHourLabel', () => {
  const kolkata = { hour: 17, minute: 30 };
  it('shows the whole hour as the hour label does', () => {
    const f = makeFormatter('en', '24h');
    expect(secondaryHourLabel(f, { hour: 21, minute: 0 })).toBe('21:00');
  });

  it('shows a half-hour zone as one time, 24 hours', () => {
    expect(secondaryHourLabel(makeFormatter('en', '24h'), kolkata)).toBe('17:30');
  });

  it('shows a half-hour zone as one time, 12 hours', () => {
    expect(secondaryHourLabel(makeFormatter('en', '12h'), kolkata).replace(/\s/g, ' ')).toBe('5:30 PM');
  });
});
