import { describe, expect, it } from 'vitest';
import { isScheduledDark, msUntilNextSwitch, wantsDark } from './schedule';

const at = (h: number, m = 0) => new Date(2026, 10, 5, h, m);

describe('the theme on a schedule (Daybook)', () => {
  it('is dark from the evening until the morning', () => {
    const light = 7 * 60;
    const dark = 19 * 60;
    expect(isScheduledDark(at(6, 59), light, dark)).toBe(true);
    expect(isScheduledDark(at(7), light, dark)).toBe(false);
    expect(isScheduledDark(at(18, 59), light, dark)).toBe(false);
    expect(isScheduledDark(at(19), light, dark)).toBe(true);
    expect(isScheduledDark(at(23, 30), light, dark)).toBe(true);
  });

  it('works the other way round, and never darkens with the same two times', () => {
    expect(isScheduledDark(at(13), 15 * 60, 12 * 60)).toBe(true);
    expect(isScheduledDark(at(16), 15 * 60, 12 * 60)).toBe(false);
    expect(isScheduledDark(at(20), 600, 600)).toBe(false);
  });

  it('wakes up at the next switch', () => {
    expect(msUntilNextSwitch(at(18, 30), 420, 1140)).toBe(30 * 60000);
    expect(msUntilNextSwitch(at(20), 420, 1140)).toBe(11 * 3600000);
  });

  it('picks the pair by the mode', () => {
    const night = () => true;
    expect(wantsDark({ themeMode: 'fixed' }, night)).toBeNull();
    expect(wantsDark({ themeMode: 'system' }, night)).toBe(true);
    expect(wantsDark({ themeMode: 'schedule', lightFrom: 420, darkFrom: 1140 }, night, at(12))).toBe(false);
    expect(wantsDark({ themeMode: 'schedule' }, night, at(21))).toBe(true);
  });
});
