import { create } from 'zustand';
import { DEFAULT_DARK_FROM, DEFAULT_LIGHT_FROM } from '@/theme/schedule';
import type { MapsProvider } from '@/daybook/maps';
import type { EventTemplate } from '@/daybook/templates';

/** Daybook: the round + button: its menu, or one of its entries at once. */
export type FabAction = 'menu' | 'event' | 'task' | 'quick';
export const FAB_ACTIONS: readonly FabAction[] = ['menu', 'event', 'task', 'quick'];
import { createJSONStorage, persist } from 'zustand/middleware';
import { deviceStorage } from '@/daybook/device';
import { tabIsCurrent } from '@/lib/tabs';
import { currentFontId, currentThemeId, renamedThemeId } from '@/theme/legacy';
import { DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME, pickableThemeId } from '@/theme/themes';

export type ViewType = 'day' | 'days' | 'week' | 'month' | 'year' | 'agenda';
/** Views in menu order, with their letter and number shortcuts. */
export const VIEWS: { id: ViewType; key: string; digit: string }[] = [
  { id: 'day', key: 'D', digit: '1' },
  { id: 'days', key: 'X', digit: '4' },
  { id: 'week', key: 'W', digit: '2' },
  { id: 'month', key: 'M', digit: '3' },
  { id: 'year', key: 'Y', digit: '6' },
  { id: 'agenda', key: 'A', digit: '5' },
];

/** Daybook: 'schedule' switches between the light and dark theme at set times of day. */
export type ThemeMode = 'fixed' | 'system' | 'schedule';
export type Density = 'comfortable' | 'compact';
export type EventStyle = 'filled' | 'tonal' | 'soft' | 'outline';
/** Corner rounding of the whole interface. */
export type Shape = 'sharp' | 'rounded' | 'round';
/** How the calendar sits in the frame: attached to the bottom edge or a floating card. */
export type Surface = 'panel' | 'card';
/**
 * Size of the interface's text: 'system' follows the system's font size (on
 * Android; 1 in a browser, whose own default size already counts), a number
 * is a factor chosen in Settings. `effectiveTextScale` (lib/display.ts) turns
 * it into the factor in use.
 */
export type TextSize = 'system' | number;

/**
 * A calendar's own default notifications (minutes before the start, as
 * `defaultAlarms`), for its events with a time and for its all-day events.
 * A kind that is absent follows the general default; an empty list is "no
 * notification".
 */
export interface CalendarAlarms {
  timed?: number[];
  allDay?: number[];
}

export const MIN_CUSTOM_DAYS = 2;
export const MAX_CUSTOM_DAYS = 7;

/** The range of a text size chosen by hand. A value outside it (from a damaged or foreign store) is not taken. */
export const MIN_TEXT_SIZE = 0.75;
export const MAX_TEXT_SIZE = 1.5;

export interface Settings {
  themeMode: ThemeMode;
  theme: string;
  lightTheme: string;
  darkTheme: string;
  /** Daybook: with themeMode 'schedule', the light theme from this time of day (minutes past midnight)… */
  lightFrom: number;
  /** …and the dark theme from this one. */
  darkFrom: number;
  /** Replaces the theme's primary colour; empty for the theme's own. */
  accentColor: string;
  density: Density;
  /** Daybook: dates and headings in a book serif (Source Serif 4). */
  serifHeadings: boolean;
  /** Daybook: the map site a tapped address opens in a browser (the app uses the phone's maps app). */
  mapsProvider: MapsProvider;
  /** Daybook: what the round + button on phones does: show its menu, or start one thing straight away. */
  fabAction: FabAction;
  eventStyle: EventStyle;
  shape: Shape;
  surface: Surface;
  fontFamily: string;
  textSize: TextSize;
  /** 0 = Sunday, 1 = Monday, 6 = Saturday. */
  weekStartsOn: 0 | 1 | 6;
  timeFormat: '12h' | '24h' | 'auto';
  defaultView: ViewType;
  /** Number of days in the custom "N days" view. */
  customDays: number;
  showWeekNumbers: boolean;
  showWeekends: boolean;
  dimPastEvents: boolean;
  showDeclinedEvents: boolean;
  showSecondaryTimezone: boolean;
  secondaryTimezone: string;
  defaultEventDuration: number;
  defaultAlarms: number[];
  defaultAllDayAlarms: number[];
  /**
   * Per calendar id, the calendars that have default notifications of their
   * own (lib/calendarAlarms.ts). Set in the calendar's dialog, not on the
   * Settings page, so "Reset settings" leaves it alone.
   */
  calendarAlarms?: Record<string, CalendarAlarms>;
  /**
   * Daybook: event templates (src/daybook/templates.ts), on this device only.
   * Optional with no default: a store without it (every one saved before)
   * has none, so no migration step is needed, and "Reset settings" leaves
   * them alone like `calendarAlarms`. Always read through `templatesOf`,
   * which drops whatever is not a template.
   */
  eventTemplates?: EventTemplate[];
  defaultCalendarId?: string;
  defaultTaskListId?: string;
  /** Extra addresses (comma separated) that identify the user in invitations. */
  myEmails: string;
  showTasksInCalendar: boolean;
  showCompletedTasks: boolean;
  tasksPanelOpen: boolean;
  sidebarCollapsed: boolean;
  syncIntervalMinutes: number;
  notificationsEnabled: boolean;
  /** Daybook (Android): a read-only copy of the calendars in the phone's own calendar, for Android Auto. */
  phoneCalendar: boolean;
  /** Daybook (Android): a notification each morning with the day's events and tasks. */
  morningSummary: boolean;
  /** Its time, in minutes past midnight. */
  morningSummaryMinutes: number;
  dayStartHour: number;
  /** Daybook: the hour working time ends (0-24); "Schedule" on a task looks for free time between `dayStartHour` and this. */
  dayEndHour: number;
  /** Daybook: the list of the tasks panel shown (src/daybook/taskLists.ts). */
  tasksSmartList: 'today' | 'upcoming' | 'anytime' | 'done';
  /** Daybook: how the tasks panel orders a group. */
  tasksSort: 'date' | 'priority' | 'title' | 'created';
  /** Daybook: weather (high/low and a glyph) under each day; off until chosen, as it asks a weather service through the server. */
  weatherEnabled: boolean;
  /** 'auto' follows the language region (Fahrenheit for the US). */
  weatherUnit: 'auto' | 'f' | 'c';
  /** Where the weather is for: a town or ZIP code found through the server's place search; coordinates are rounded to 2 decimals. */
  weatherPlace?: { name: string; lat: number; lon: number };
}

/** The first day of the week where this device is: from Intl's week info, else from the region. */
export function localWeekStart(locale = typeof navigator !== 'undefined' ? navigator.language : 'en-US'): 0 | 1 | 6 {
  try {
    const loc = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const first = (loc.getWeekInfo?.() ?? loc.weekInfo)?.firstDay;
    if (first === 7) return 0;
    if (first === 1) return 1;
    if (first === 6) return 6;
    const region = loc.maximize().region ?? '';
    return ['US', 'CA', 'MX', 'BR', 'JP', 'KR', 'PH', 'IL', 'IN', 'AU', 'ZA', 'TW', 'HK'].includes(region) ? 0 : 1;
  } catch {
    return 1;
  }
}

export const DEFAULT_SETTINGS: Settings = {
  // Light, whatever the system's scheme; "Sync with system" is a choice.
  // Daybook: Hearth by day, Lamplight at night.
  themeMode: 'system',
  theme: DEFAULT_LIGHT_THEME,
  lightTheme: DEFAULT_LIGHT_THEME,
  darkTheme: DEFAULT_DARK_THEME,
  lightFrom: DEFAULT_LIGHT_FROM,
  darkFrom: DEFAULT_DARK_FROM,
  accentColor: '',
  density: 'comfortable',
  serifHeadings: true,
  mapsProvider: 'google',
  fabAction: 'menu',
  eventStyle: 'filled',
  shape: 'rounded',
  surface: 'panel',
  fontFamily: 'inter',
  textSize: 'system',
  // Daybook: the device's own first day of the week (Sunday in the US), Monday where it can't tell.
  weekStartsOn: localWeekStart(),
  timeFormat: 'auto',
  defaultView: 'week',
  customDays: 4,
  showWeekNumbers: false,
  showWeekends: true,
  dimPastEvents: true,
  showDeclinedEvents: true,
  showSecondaryTimezone: false,
  secondaryTimezone: 'UTC',
  defaultEventDuration: 30,
  defaultAlarms: [15],
  defaultAllDayAlarms: [],
  myEmails: '',
  showTasksInCalendar: true,
  showCompletedTasks: false,
  tasksPanelOpen: false,
  sidebarCollapsed: false,
  syncIntervalMinutes: 5,
  notificationsEnabled: true,
  phoneCalendar: false,
  morningSummary: true,
  morningSummaryMinutes: 7 * 60,
  dayStartHour: 7,
  dayEndHour: 18,
  tasksSmartList: 'today',
  tasksSort: 'date',
  weatherEnabled: false,
  weatherUnit: 'auto',
};

/** Version of the stored settings; `migrateSettings` brings older ones up to it. */
export const SETTINGS_VERSION = 6;

export function isTextSize(value: unknown): value is TextSize {
  return value === 'system' || (typeof value === 'number' && Number.isFinite(value) && value >= MIN_TEXT_SIZE && value <= MAX_TEXT_SIZE);
}

/**
 * Brings settings saved by an older version up to date. Fields it does not
 * know are left alone, so it also works on a partial set. Every step looks at
 * the fields it is about and does nothing when they are absent.
 */
export function migrateSettings(state: unknown, version: number): Partial<Settings> {
  return migrateDaybookSettings(migrateUpstreamSettings(state, version), version);
}

/** The first steps, versions 1 to 4, from before Daybook's own (they only touch fields they know). */
export function migrateUpstreamSettings(state: unknown, version: number): Partial<Settings> {
  const s = { ...((state ?? {}) as Partial<Settings> & { fontScale?: unknown }) };
  // v2: reminders are on by default (they used to be opt-in).
  if (version < 2) s.notificationsEnabled = true;
  // v3: themes got new names, and some fonts were renamed or dropped. Only
  // the renaming of then: v4 below still has to tell what was a default.
  if (version < 3) {
    for (const key of ['theme', 'lightTheme', 'darkTheme'] as const) {
      if (typeof s[key] === 'string') s[key] = renamedThemeId(s[key]);
    }
    if (typeof s.fontFamily === 'string') s.fontFamily = currentFontId(s.fontFamily);
  }
  // v4: light by default, a new theme set, and the text size that can follow
  // the system. A set that already has `textSize` was written by version 4 or
  // later, even when it says 3, and has nothing of this step left to do.
  if (version < 4 && !('textSize' in s)) migrateToV4(s);
  return s;
}

/**
 * v5 (Daybook): only Hearth, Pine and Lamplight are offered. A theme of
 * upstream's becomes the offered one of the same lightness, and an
 * appearance nobody changed follows the system with Daybook's pair.
 */
export function migrateDaybookSettings(state: Partial<Settings>, version: number): Partial<Settings> {
  const s = { ...state };
  if (version < 5) {
    const untouched = (s.themeMode ?? 'fixed') === 'fixed' && (s.theme ?? 'daylight') === 'daylight' && !s.accentColor;
    for (const key of ['theme', 'lightTheme', 'darkTheme'] as const) {
      if (typeof s[key] === 'string') s[key] = pickableThemeId(s[key]);
    }
    if (untouched) {
      s.themeMode = 'system';
      s.lightTheme = DEFAULT_LIGHT_THEME;
      s.darkTheme = DEFAULT_DARK_THEME;
    }
  }
  // v6: the interface is English only; a stored language choice is dropped.
  if (version < 6) {
    const old = s as Record<string, unknown>;
    delete old.language;
    delete old.deviceLanguage;
  }
  return s;
}

function migrateToV4(s: Partial<Settings> & { fontScale?: unknown }): void {
  // Asked before the theme ids move on: an appearance nobody changed is
  // "Sync with system" with the two default themes and no accent colour,
  // the defaults up to version 3. Strictly 'system': a set without the field
  // says nothing about it.
  const untouched = s.themeMode === 'system' && (s.lightTheme ?? 'daylight') === 'daylight' && (s.darkTheme ?? 'graphite') === 'graphite' && !s.accentColor;
  for (const key of ['theme', 'lightTheme', 'darkTheme'] as const) {
    if (typeof s[key] === 'string') s[key] = currentThemeId(s[key]);
  }
  if (untouched) {
    s.themeMode = 'fixed';
    s.theme = 'daylight';
  }
  // The text size was a factor with 1 for "normal": normal now follows the system.
  if ('fontScale' in s) {
    const scale = s.fontScale;
    delete s.fontScale;
    if (scale === 1) s.textSize = 'system';
    else if (isTextSize(scale)) s.textSize = scale;
  }
}

type PersistErrorListener = (error: unknown) => void;
const persistErrorListeners = new Set<PersistErrorListener>();
let lastWriteFailed = false;

/**
 * Calls `listener` whenever the settings could not be saved on this device
 * (storage full, blocked or gone). The change still applies for as long as
 * the app runs; `update` never throws for it. Returns a function that stops
 * listening.
 */
export function onPersistError(listener: PersistErrorListener): () => void {
  persistErrorListeners.add(listener);
  return () => void persistErrorListeners.delete(listener);
}

/** Whether the last attempt to save the settings on this device failed. */
export function settingsWriteFailed(): boolean {
  return lastWriteFailed;
}

function persistFailed(error: unknown): void {
  lastWriteFailed = true;
  for (const listener of [...persistErrorListeners]) {
    try {
      listener(error);
    } catch {
      // One listener's failure is not the store's.
    }
  }
}

const VALID_VIEWS = new Set<string>(VIEWS.map((v) => v.id));

function sanitizeCustomDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SETTINGS.customDays;
  return Math.max(MIN_CUSTOM_DAYS, Math.min(14, Math.round(value)));
}

interface SettingsStore extends Settings {
  update: (patch: Partial<Settings>) => void;
  reset: () => void;
}

export const useSettings = create<SettingsStore>()(
  persist(
    (set) => ({
      ...DEFAULT_SETTINGS,
      update: (patch) => set(patch),
      reset: () => set(DEFAULT_SETTINGS),
    }),
    {
      name: 'calendar.settings',
      version: SETTINGS_VERSION,
      // A tab whose accounts are out of date would write back the e-mail
      // addresses of an account that another tab removed.
      storage: createJSONStorage(() => {
        // Daybook: sessionStorage for a "not my device" sign-in.
        const storage = deviceStorage();
        return {
          getItem: (name) => storage.getItem(name),
          setItem: (name, value) => {
            if (!tabIsCurrent()) return;
            try {
              storage.setItem(name, value);
              lastWriteFailed = false;
            } catch (error) {
              persistFailed(error);
            }
          },
          removeItem: (name) => {
            if (!tabIsCurrent()) return;
            try {
              storage.removeItem(name);
            } catch (error) {
              persistFailed(error);
            }
          },
        };
      }),
      migrate: (state, version) => migrateSettings(state, version) as SettingsStore,
      merge: (persisted, current) => {
        const raw = persisted && typeof persisted === 'object' ? (persisted as Partial<Settings>) : {};
        const merged: SettingsStore = { ...current, ...raw, update: current.update, reset: current.reset };
        merged.customDays = sanitizeCustomDays(merged.customDays);
        if (typeof merged.defaultView !== 'string' || !VALID_VIEWS.has(merged.defaultView)) {
          merged.defaultView = DEFAULT_SETTINGS.defaultView;
        }
        return merged;
      },
    },
  ),
);
