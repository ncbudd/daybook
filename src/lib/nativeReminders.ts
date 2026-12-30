// Bridge to the native reminder engine (android/app/src/main/java/org/ncbudd/daybook/reminders).
import { registerPlugin } from '@capacitor/core';
import type { AgendaItem } from '@/daybook/agenda';
import type { SnoozedRecord, StandingRecord } from './standing';

export interface NativeReminder {
  key: string;
  at: number;
  title: string;
  /**
   * With `start`: the line below the time, the place (or nothing). Without:
   * the whole text, as a test notification has it.
   */
  body: string;
  /**
   * The event's start or the task's due time, in ms. The notification words
   * it when it is shown ("Today at 18:00", reminders/RelativeWhen.java).
   */
  start?: number;
  /** The item takes whole days: `start` names a day, and the notification names the day alone. */
  allDay?: boolean;
  /**
   * Tied to the wall clock rather than an instant (all-day events, date-only
   * task dues, times without a zone, each with a relative trigger): moved
   * with the clock when the device changes time zone.
   */
  floating?: boolean;
  /** Daybook: the notification stays until the item is dealt with (src/lib/persistent.ts). */
  persistent?: boolean;
  /** Daybook: a task's (its persistent notification offers Done). */
  task?: boolean;
  /** Daybook: the item's UID: tells the phone which of its own reminders (from the background refresh) is the same one. */
  uid?: string;
  /** Daybook: calendar cannot be written to, so a persistent task notification must not offer Done. */
  readOnly?: boolean;
}

export interface SyncCalendarConfig {
  key: string;
  name: string;
  url: string;
  username: string;
  password: string;
  visible: boolean;
  components: string[];
  /** Daybook: the calendar's colour, for its copy in the phone's calendar. */
  color?: string;
  /** Daybook: shown in the app, so in the widget and the morning summary. */
  shown?: boolean;
  /** Daybook: calendar cannot be written to, so notifications/widgets must not offer Done. */
  readOnly?: boolean;
  /** Daybook: the UIDs of items with changes not sent yet: the background refresh leaves what the app set for them. */
  waiting?: string[];
}

/**
 * Daybook: how far the app's copy of a server calendar goes: when its account
 * last synced (ms), and the UIDs of the items changed here since. The phone's
 * background refresh may have read the calendar later than that.
 */
export interface AppCopy {
  at: number;
  changed: string[];
}

export interface ReminderStatus {
  permission: 'granted' | 'denied' | 'prompt';
  /** Android: whether this install ever put the system's permission dialog on screen. */
  asked?: boolean;
  systemEnabled: boolean;
  channelEnabled: boolean;
  exactAlarms: boolean;
  ignoringBatteryOptimizations: boolean;
  scheduled: number;
  upcoming: number;
  nextAt?: number;
  nextTitle?: string;
  workerLastRun: number;
  workerLastSuccess: number;
  workerLastError?: string;
  sdk: number;
}

/** Daybook: a Done tapped on a task's notification, waiting for the app (reminders/PendingDone.java). */
export interface PendingDoneItem {
  /** What `ackPendingDone` removes it by. */
  id: string;
  cal: string;
  uid: string;
  due?: number;
  /** When the Done tap was queued (ms), if reported by the native queue. */
  at?: number;
  addedAt?: number;
}

interface RemindersPlugin {
  /** `behind`: of a calendar in `copies` the phone kept what its background refresh read later (AppCopy.java). */
  setReminders(options: { sets: Record<string, NativeReminder[]>; enabled: boolean; copies?: Record<string, AppCopy> }): Promise<{ scheduled: number; behind?: boolean }>;
  setSyncConfig(options: {
    config: { enabled: boolean; horizonDays: number; calendars: SyncCalendarConfig[]; phoneCalendar?: boolean; summary?: { enabled: boolean; minutes: number } };
  }): Promise<void>;
  /** Daybook: the coming days, for the home-screen widget and the morning summary (src/daybook/agenda.ts). */
  setAgenda(options: { items: AgendaItem[]; calendars?: { id: string; name: string; color: string }[]; /** The 12/24-hour setting, for the times Android writes. */ clock?: '12h' | '24h' | 'auto'; copies?: Record<string, AppCopy> }): Promise<{ behind?: boolean }>;
  runBackgroundSync(): Promise<void>;
  getStatus(): Promise<ReminderStatus>;
  /**
   * `shown` (Android): whether the system's dialog was on screen. It is false
   * when the permission was turned down for good, and when the app was not in
   * front, where Android shows no dialog.
   */
  requestNotificationPermission(): Promise<{ permission: ReminderStatus['permission']; shown?: boolean }>;
  openNotificationSettings(): Promise<void>;
  openExactAlarmSettings(): Promise<void>;
  openBatterySettings(): Promise<void>;
  testNotification(options: { delaySeconds: number; title: string; body: string }): Promise<void>;
  listUpcoming(): Promise<{ reminders: NativeReminder[] }>;
  /** Daybook: the persistent notifications on screen (src/lib/standing.ts). */
  listStanding(): Promise<{ standing: StandingRecord[] }>;
  /** Daybook: takes down those whose items are dealt with. */
  clearStanding(options: { notices: number[] }): Promise<void>;
  /** Daybook: snoozed reminders still to come, and taking back those whose items are dealt with (src/lib/standing.ts). */
  listSnoozed(): Promise<{ snoozed: SnoozedRecord[] }>;
  clearSnoozed(options: { keys: string[] }): Promise<void>;
  /**
   * Daybook: tasks marked done on notifications that the phone left to the app (kept on the device, or
   * a rule only the app knows). They stay queued until acknowledged with `ackPendingDone` (src/lib/pendingDone.ts).
   */
  takePendingDone(): Promise<{ items: PendingDoneItem[] }>;
  /** Daybook: removes the queued entries the app has dealt with. */
  ackPendingDone(options: { ids: string[] }): Promise<{ removed: number }>;
  addListener(event: 'tasksChanged' | 'pendingDone', listener: () => void): Promise<{ remove: () => Promise<void> }>;
}

export const NativeReminders = registerPlugin<RemindersPlugin>('Reminders');
