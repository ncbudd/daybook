// Daybook: the theme on a schedule, for a phone that has no dark mode by the
// clock of its own (or one that is not set to use it): dark from one time of
// day, light from another, whatever the system says.

/** Minutes past midnight. */
const minutesOf = (d: Date) => d.getHours() * 60 + d.getMinutes();

/**
 * Whether it is dark-theme time at `now`: from `darkFrom` until `lightFrom`
 * (minutes past midnight), across midnight when `darkFrom` comes later in the
 * day than `lightFrom`, as it usually does. The same two times: never dark.
 */
export function isScheduledDark(now: Date, lightFrom: number, darkFrom: number): boolean {
  const m = minutesOf(now);
  if (lightFrom === darkFrom) return false;
  return darkFrom > lightFrom ? m >= darkFrom || m < lightFrom : m >= darkFrom && m < lightFrom;
}

/** Milliseconds from `now` until the next of the two switches (at least a second). */
export function msUntilNextSwitch(now: Date, lightFrom: number, darkFrom: number): number {
  const at = (minutes: number) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(minutes / 60), minutes % 60, 0, 0);
    if (d <= now) d.setDate(d.getDate() + 1);
    return d.getTime() - now.getTime();
  };
  return Math.max(1000, Math.min(at(lightFrom), at(darkFrom)));
}

export type ThemeChoice = {
  themeMode?: unknown;
  theme?: unknown;
  lightTheme?: unknown;
  darkTheme?: unknown;
  lightFrom?: unknown;
  darkFrom?: unknown;
};

/**
 * Whether the light/dark pair applies and which of the two: `null` for one
 * fixed theme, else true for the dark one. `systemDark` is the system's
 * choice, read only when the settings follow it.
 */
export function wantsDark(s: ThemeChoice, systemDark: () => boolean, now = new Date()): boolean | null {
  if (s.themeMode === 'system') return systemDark();
  if (s.themeMode === 'schedule') {
    const light = typeof s.lightFrom === 'number' ? s.lightFrom : DEFAULT_LIGHT_FROM;
    const dark = typeof s.darkFrom === 'number' ? s.darkFrom : DEFAULT_DARK_FROM;
    return isScheduledDark(now, light, dark);
  }
  return null;
}

/** 7:00 AM and 7:00 PM. */
export const DEFAULT_LIGHT_FROM = 7 * 60;
export const DEFAULT_DARK_FROM = 19 * 60;
