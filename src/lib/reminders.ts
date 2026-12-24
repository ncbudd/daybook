// Reminder scheduling.
//
// * Android: reminders for the next 45 days are handed to a native engine
//   that schedules exact AlarmManager alarms, restores them after reboots,
//   and refreshes server calendars hourly in the background (WorkManager),
//   so reminders fire even when the app is closed or never opened.
// * Web: timers for alarms in the next 24 hours fire Notification API popups
//   (or an in-app toast when permission is missing) while the tab is open.
//
// A notification names the time of its event or task as seen when it is
// shown, not when the reminder was computed: "Today at 18:00", "Tomorrow at
// 9:00", "Thursday at 18:00", further away the short date; an all-day item
// gets the day alone. The place goes on a second line. The Android engine
// words it the same way (reminders/RelativeWhen.java), so it gets the item's
// time rather than a text.
import { differenceInCalendarDays } from 'date-fns';
import { t, resolveLang, translate } from '@/i18n';
import { onServerWrite, staleCalendars, useData, type Calendar } from '@/store/data';
import { useOutbox } from '@/store/outbox';
import { PhoneCalendar } from '@/daybook/phoneCalendar';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { makeFormatter, type Formatter } from '@/hooks/useFormat';
import { expandEvent } from './ical/events';
import { shownTitle } from './hidden';
import { mayOverlap, parseObject, type RawObject } from './ical/parse';
import { readTask } from './ical/tasks';
import { selfEmailsByAccount } from './identity';
import { isNative } from './platform';
import { App as CapApp } from '@capacitor/app';
import { NativeReminders, type AppCopy, type NativeReminder, type PendingDoneItem } from './nativeReminders';
import { SUMMARY_SET, agendaCalendars, computeAgenda, summaryReminders } from '@/daybook/agenda';
import { standingToken } from './persistent';
import { leaveKeySuffix, leaveNowAt } from './travel';
import type { Occurrence } from './ical/types';
import { dealtWith, snoozedDealtWith, type StandingRecord } from './standing';
// Daybook: marks done the tasks whose notification's Done the phone could not finish itself.
import { finishPendingDone, takePendingDone } from './pendingDone';

export interface Reminder {
  id: number;
  key: string;
  calendarId: string;
  at: Date;
  title: string;
  /**
   * The event's start or the task's due time, which the notification words
   * when it is shown (`reminderText`).
   */
  start: Date;
  end: Date;
  allDay: boolean;
  location?: string;
  /** A task: `start` and `end` are both its due time. */
  task?: boolean;
  /**
   * Wall-clock time rather than an instant: the item's time names no zone
   * (all-day events, date-only task dues, times without TZID or UTC) and the
   * trigger is relative to it. Moves with the clock when the zone changes.
   */
  floating?: boolean;
  /** Daybook: its notification stays until the item is dealt with (src/lib/persistent.ts). */
  persistent?: boolean;
  /** Daybook: the item's UID (persistent notifications and Done actions identify the item by it). */
  uid?: string;
  /** Daybook: calendar cannot be written to, so notifications should not offer Done. */
  readOnly?: boolean;
}

const WEB_HORIZON = 24 * 3600000;
export const NATIVE_HORIZON_DAYS = 45;

/** FNV-1a; identical to Reminder.idFor() on Android. */
export function reminderId(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 1) & 0x7fffffff;
}

/**
 * Notifications one event or task may set off (per instance). Anyone can put
 * an item into a calendar the user shows (a feed, an invitation), and its
 * VALARMs as written would otherwise each be a notification in the app's name.
 */
export const MAX_ALARMS_PER_ITEM = 5;

/** Longer titles and places are not shown in a notification: no real item needs one, a message posing as the app might. */
export const MAX_REMINDER_TEXT = 200;

/** The item's distinct reminder offsets, at most `MAX_ALARMS_PER_ITEM`: those nearest its time. */
export function cappedAlarms(offsets: readonly number[]): number[] {
  const distinct = [...new Set(offsets)];
  if (distinct.length <= MAX_ALARMS_PER_ITEM) return distinct;
  return distinct
    .sort((a, b) => Math.abs(a) - Math.abs(b) || b - a)
    .slice(0, MAX_ALARMS_PER_ITEM)
    .sort((a, b) => a - b);
}

/** A notification's title: the item's own, or a plain one for an empty or overlong title. */
function reminderTitle(title: string, task: boolean): string {
  if (title.length > MAX_REMINDER_TEXT) return t(task ? 'reminders.title.task' : 'reminders.title.event');
  return title || t('grid.noTitle');
}

/**
 * How long after its time a reminder this page has not shown yet is still set
 * off: a timer a frozen or throttled tab runs late must not lose its reminder
 * to a recomputation in between. As MISSED_GRACE_MS on Android.
 */
export const LATE_MS = 30 * 60000;

/**
 * A reminder's key: the item, its time and the offset. The item's time is in
 * it so that a reminder of a moved item is a new one, which fires even when
 * the earlier one already did. Earlier versions keyed an event's reminders
 * without its time; for a reminder whose time has passed, Android also counts
 * one shown under that key as shown (ReminderStore.earlierKey), so the change
 * of keys sets off none twice.
 */
export function reminderKey(item: string, time: Date, minutes: number): string {
  return `${item}|${time.getTime()}|${minutes}`;
}

/** Of two instances a fixed trigger at `at` could go with, true when `a` is the better one: the first at or after it, else the last before it. */
function nearerAfter(a: Date, b: Date, at: Date): boolean {
  const aAfter = a >= at;
  if (aAfter !== b >= at) return aAfter;
  return aAfter ? a < b : a > b;
}

/**
 * The moment `minutes` before `start`, its whole days counted on the
 * calendar, as RFC 5545 (3.3.6) counts the days and weeks of a duration: a
 * reminder a day or a week before stays at the same time on the clock when
 * the clocks change in between. The rest is exact time. Days are those of
 * the device's calendar, the one the app shows.
 */
export function triggerAt(start: Date, minutes: number): Date {
  const days = Math.trunc(minutes / 1440);
  const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() - days, start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds());
  return new Date(day.getTime() - (minutes - days * 1440) * 60000);
}

/**
 * All reminders that fire between now and now + horizon, for every calendar
 * (hidden calendars still remind you; hiding only declutters the view), or
 * for the calendars `only` picks. With `lateMs`, also those that came due
 * that long before now (see LATE_MS).
 */
export function computeReminders(now: Date, horizonMs: number, only?: (calendar: Calendar) => boolean, lateMs = 0): Reminder[] {
  const { accounts, calendars, objects } = useData.getState();
  const s = useSettings.getState();
  const self = selfEmailsByAccount(accounts, s.myEmails);
  const from = new Date(now.getTime() - lateMs);
  const end = new Date(now.getTime() + horizonMs);
  // Look ahead far enough for alarms set up to 4 weeks in advance.
  const expandEnd = new Date(end.getTime() + 28 * 86400000);
  const out: Reminder[] = [];

  for (const cal of calendars) {
    if (only && !only(cal)) continue;
    for (const raw of Object.values(objects[cal.id] ?? {})) {
      if (!mayOverlap(raw, from.getTime(), expandEnd.getTime())) continue;
      const obj = parseObject(raw);
      if (!obj) continue;
      if (obj.kind === 'event') {
        let occs;
        try {
          occs = expandEvent(obj, from, expandEnd, self.get(cal.accountId));
        } catch {
          continue;
        }
        // A trigger at a fixed instant fires once, not once per instance of a
        // series: it goes with the instance it is nearest before (RFC 5545 3.8.6.3).
        const fixed = new Map<number, Reminder>();
        for (const occ of occs) {
          // No reminders for cancelled events or invitations the user declined.
          if (occ.status === 'CANCELLED' || occ.selfStatus === 'DECLINED') continue;
          // Daybook: "Leave now" at the start minus the travel time (src/lib/travel.ts).
          const leave = leaveNowReminder(occ, cal.id, from, end);
          if (leave) out.push(leave);
          for (const minutes of cappedAlarms(occ.alarms)) {
            // A trigger at a fixed instant is that instant; one relative to the start counts its days on the calendar.
            const at = occ.fixedAlarms?.includes(minutes) ? new Date(occ.start.getTime() - minutes * 60000) : triggerAt(occ.start, minutes);
            if (at < from || at > end) continue;
            const key = reminderKey(occ.key, occ.start, minutes);
            const reminder: Reminder = {
              id: reminderId(key),
              key,
              calendarId: cal.id,
              at,
              title: reminderTitle(shownTitle(occ, t), false),
              start: occ.start,
              end: occ.end,
              allDay: occ.allDay,
              location: (!occ.hidden && occ.location.length <= MAX_REMINDER_TEXT && occ.location) || undefined,
              floating: occ.floating && !occ.fixedAlarms?.includes(minutes),
              uid: occ.uid,
              ...(occ.persistent ? { persistent: true } : {}),
            };
            if (!occ.fixedAlarms?.includes(minutes)) out.push(reminder);
            else {
              const other = fixed.get(at.getTime());
              if (!other || nearerAfter(occ.start, other.start, at)) fixed.set(at.getTime(), reminder);
            }
          }
        }
        out.push(...fixed.values());
      } else if (obj.kind === 'task') {
        const task = readTask(obj);
        if (!task || task.completed || task.status === 'CANCELLED' || !task.due) continue;
        for (const minutes of cappedAlarms(task.alarms)) {
          const at = triggerAt(task.due, minutes);
          if (at < from || at > end) continue;
          const key = reminderKey(task.objectUrl, task.due, minutes);
          out.push({
            id: reminderId(key),
            key,
            calendarId: cal.id,
            at,
            title: reminderTitle(task.title, true),
            start: task.due,
            end: task.due,
            allDay: task.dueAllDay,
            task: true,
            floating: !!task.dueFloating,
            uid: task.uid,
            ...(cal.readOnly ? { readOnly: true } : {}),
            ...(task.persistent ? { persistent: true } : {}),
          });
        }
      }
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * Daybook: the "Leave now" reminder of an instance with a travel time
 * (src/lib/travel.ts), when it fires between `from` and `end`. None for an
 * all-day event, or when one of the instance's reminders already fires at
 * that moment. Its key ends in "leave" and the minutes, so it is never taken
 * for one of the others; it shares their notification (ReminderNotifier
 * replaces the earlier one of an item). As ReminderSyncWorker.leaveNowReminder.
 */
export function leaveNowReminder(occ: Occurrence, calendarId: string, from: Date, end: Date): Reminder | null {
  const at = leaveNowAt(occ.start, occ.allDay, occ.travel, cappedAlarms(occ.alarms));
  if (!at || at < from || at > end) return null;
  const key = `${occ.key}|${occ.start.getTime()}|${leaveKeySuffix(occ.travel!)}`;
  return {
    id: reminderId(key),
    key,
    calendarId,
    at,
    title: t('travel.leaveNow', { title: reminderTitle(shownTitle(occ, t), false) }),
    start: occ.start,
    end: occ.end,
    allDay: false,
    location: (!occ.hidden && occ.location.length <= MAX_REMINDER_TEXT && occ.location) || undefined,
    floating: occ.floating,
    uid: occ.uid,
    ...(occ.persistent ? { persistent: true } : {}),
  };
}

/** Days ahead that a notification names by their weekday; a week ahead would share today's name. */
const WEEKDAY_NAMES_UP_TO = 6;

/** The formatter of the interface's language and clock, as the settings have them now. */
function currentFormatter(): Formatter {
  const s = useSettings.getState();
  return makeFormatter(resolveLang(s), s.timeFormat);
}

/**
 * The time of an event or a task as a notification shown at `now` names it:
 * today, tomorrow and yesterday by name ("Today at 18:00", "Tomorrow at
 * 9:00"), the rest of the coming week by the weekday ("Thursday at 18:00",
 * "Friday at 18:00"), anything further by the short date, with the
 * year when it is another one. An all-day item gets the day alone. As
 * RelativeWhen.java does on Android.
 */
export function whenText(start: Date, allDay: boolean, now: Date, fmt: Formatter = currentFormatter()): string {
  const days = differenceInCalendarDays(start, now);
  let day: string;
  if (days === 0) day = translate(fmt.lang, 'reminders.when.today');
  else if (days === 1) day = translate(fmt.lang, 'reminders.when.tomorrow');
  else if (days === -1) day = translate(fmt.lang, 'reminders.when.yesterday');
  else if (days > 1 && days <= WEEKDAY_NAMES_UP_TO) day = fmt.date(start, { weekday: 'long' });
  else day = fmt.date(start, { day: 'numeric', month: 'short', year: start.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  return allDay ? day : translate(fmt.lang, 'reminders.when.at', { day, time: fmt.time(start) });
}

/** The text of a reminder's notification shown at `now`: the item's time, and its place on a second line. */
export function reminderText(r: Reminder, now: Date, fmt: Formatter = currentFormatter()): string {
  return [whenText(r.start, r.allDay, now, fmt), r.location].filter(Boolean).join('\n');
}

/**
 * A reminder as the native engine takes it: the item's time, which the
 * notification words when it is shown, and the place as the line below it.
 */
export function toNativeReminder(r: Reminder): NativeReminder {
  const item: NativeReminder = { key: r.key, at: r.at.getTime(), title: r.title, body: r.location ?? '', start: r.start.getTime() };
  if (r.allDay) item.allDay = true;
  if (r.floating) item.floating = true;
  // Daybook: the phone knows by the UID that a reminder of the background refresh is this one (ReminderStore.itemKey).
  if (r.uid) item.uid = r.uid;
  // Daybook: persistent notifications (StandingStore) and task Done actions.
  if (r.uid && (r.persistent || (r.task && !r.readOnly))) {
    if (r.persistent) item.persistent = true;
    if (r.task && (!r.readOnly || r.persistent)) item.task = true;
    if (r.readOnly) item.readOnly = true;
  }
  return item;
}

// -----------------------------------------------------------------------------
// Permissions

export type PermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported';

export async function notificationPermission(): Promise<PermissionState> {
  if (isNative) {
    try {
      return (await NativeReminders.getStatus()).permission;
    } catch {
      return 'prompt';
    }
  }
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission === 'default' ? 'prompt' : Notification.permission;
}

export async function requestNotificationPermission(): Promise<PermissionState> {
  if (isNative) return (await NativeReminders.requestNotificationPermission()).permission;
  if (typeof Notification === 'undefined') return 'unsupported';
  const p = await Notification.requestPermission();
  return p === 'default' ? 'prompt' : p;
}

/** The app icon of a web notification, and the white drawing for the small badge (scripts/render-icons.mjs). */
export const NOTIFICATION_ICON = '/icons/icon-192.png';
export const NOTIFICATION_BADGE = '/icons/badge-96.png';

/** Daybook: the browser's persistent notifications on screen, by token, with what judges them (src/lib/standing.ts). */
const webStanding = new Map<string, { note?: Notification; tag: string; record: StandingRecord }>();
let webNotice = 0;
let webSweepSeq = 0;
let webEnabled = true;

const SW_PENDING_DONE_CACHE = 'daybook-pending-done';

/**
 * Daybook: carries out the Dones public/sw.js kept, one by one, like the
 * phone's queue (lib/pendingDone.ts): each is taken off only once its task is
 * done, or turned out done already; the others wait for the next start.
 */
export async function drainSwPendingDone(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    if (typeof caches.has === 'function' && !(await caches.has(SW_PENDING_DONE_CACHE))) return;
    const cache = await caches.open(SW_PENDING_DONE_CACHE);
    const take = async () => {
      const items: PendingDoneItem[] = [];
      for (const req of await cache.keys()) {
        const item = (await cache
          .match(req)
          .then((res) => res?.json())
          .catch(() => null)) as { cal?: unknown; uid?: unknown; due?: unknown; at?: unknown } | null | undefined;
        if (typeof item?.cal !== 'string' || typeof item.uid !== 'string') {
          await cache.delete(req).catch(() => {});
          continue;
        }
        const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
        items.push({ id: req.url, cal: item.cal, uid: item.uid, due: number(item.due), at: number(item.at) });
      }
      return { items };
    };
    const ack = async (ids: string[]) => {
      for (const id of ids) await cache.delete(id);
    };
    await takePendingDone({ take, ack, done: finishPendingDone });
  } catch {
    /* cache unavailable */
  }
}

function closeSwNotification(tag: string) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker
    .getRegistration()
    .then((reg) => reg?.getNotifications({ tag }))
    .then((list) => list?.forEach((n) => n.close()))
    .catch(() => {});
}

function show(title: string, body: string, r?: Reminder) {
  const canDone = Boolean(r?.task && r.uid && r.calendarId && !r.readOnly);
  const doneAction = canDone
    ? {
        label: 'Done',
        run: () => void import('@/daybook/incoming').then((m) => m.taskDone(r!.calendarId, r!.uid!, r!.start.getTime())),
      }
    : undefined;
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    const standing = r?.persistent && r.uid && r.calendarId ? standingToken(r.uid, r.task ? r.start.getTime() : undefined) : undefined;
    const tag = standing ? `standing:${r!.calendarId}:${standing}` : canDone ? `task:${r!.calendarId}:${r!.uid}:${r!.start.getTime()}` : (r?.key ?? title);
    const recordStanding = (note?: Notification) => {
      if (!standing || !r?.uid) return;
      const key = `${r.calendarId}|${standing}`;
      webStanding.get(key)?.note?.close();
      webStanding.set(key, { note, tag, record: { notice: ++webNotice, cal: r.calendarId, uid: r.uid, token: standing, task: !!r.task, shownAt: Date.now() } });
      if (note) {
        note.onclose = () => {
          if (webStanding.get(key)?.note === note) webStanding.delete(key);
        };
      }
    };
    const showWindowNotification = () => {
      try {
        const note = new Notification(title, { body, icon: NOTIFICATION_ICON, badge: NOTIFICATION_BADGE, tag, requireInteraction: !!standing });
        if (r?.uid) {
          const ref = { cal: r.calendarId, uid: r.uid, start: r.start.getTime() };
          note.onclick = () => {
            window.focus();
            note.close();
            void import('@/daybook/openItem').then((m) => m.openItem(ref));
          };
        }
        recordStanding(note);
        return true;
      } catch {
        return false;
      }
    };
    // Daybook: a task notification shown through the service worker carries a Done button
    // (window Notification cannot show actions). Falls back to window Notification / toast.
    if (canDone && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const seq = webSweepSeq;
      const shownAt = Date.now();
      void navigator.serviceWorker
        .getRegistration()
        .then(async (reg) => {
          if (!webEnabled) return;
          if (reg?.active && typeof reg.showNotification === 'function') {
            await reg.showNotification(title, {
              body,
              icon: NOTIFICATION_ICON,
              badge: NOTIFICATION_BADGE,
              tag,
              requireInteraction: !!standing,
              data: {
                cal: r!.calendarId,
                uid: r!.uid,
                due: r!.start.getTime(),
                ...(standing ? { standing, task: !!r!.task, shownAt } : {}),
              },
              actions: [{ action: 'done', title: 'Done' }],
            } as NotificationOptions);
            if (!webEnabled) {
              closeSwNotification(tag);
              return;
            }
            recordStanding(undefined);
            if (standing && webSweepSeq !== seq) sweepWebStanding(webEnabled);
            return;
          }
          if (!showWindowNotification()) useUi.getState().toast(`${title} — ${body.split('\n')[0]}`, 'info', doneAction);
        })
        .catch(() => {
          if (!webEnabled) return;
          if (!showWindowNotification()) useUi.getState().toast(`${title} — ${body.split('\n')[0]}`, 'info', doneAction);
        });
      return;
    }
    if (showWindowNotification()) return;
  }
  useUi.getState().toast(`${title} — ${body.split('\n')[0]}`, 'info', doneAction);
}

function parseStandingSwNotification(n: Notification): StandingRecord | null {
  if (!n.tag?.startsWith('standing:')) return null;
  const noteTs = (n as Notification & { timestamp?: unknown }).timestamp;
  const fallbackAt = typeof noteTs === 'number' ? noteTs : 0;
  const data = n.data as { cal?: unknown; uid?: unknown; due?: unknown; standing?: unknown; task?: unknown; shownAt?: unknown } | null;
  if (data && typeof data.cal === 'string' && typeof data.uid === 'string') {
    const due = typeof data.due === 'number' && Number.isFinite(data.due) ? data.due : undefined;
    const token = typeof data.standing === 'string' ? data.standing : standingToken(data.uid, due);
    return {
      notice: ++webNotice,
      cal: data.cal,
      uid: data.uid,
      token,
      task: typeof data.task === 'boolean' ? data.task : due !== undefined,
      shownAt: typeof data.shownAt === 'number' ? data.shownAt : fallbackAt,
    };
  }
  const rest = n.tag.slice('standing:'.length);
  const match = useData.getState().calendars.find((c) => rest.startsWith(`${c.id}:`));
  const splitAt = match ? match.id.length : rest.indexOf(':');
  if (splitAt <= 0) return null;
  const cal = rest.slice(0, splitAt);
  const token = rest.slice(splitAt + 1);
  if (!token) return null;
  const pipe = token.lastIndexOf('|');
  const hasDue = pipe > 0 && /^\d+$/.test(token.slice(pipe + 1));
  return {
    notice: ++webNotice,
    cal,
    uid: hasDue ? token.slice(0, pipe) : token,
    token,
    task: hasDue,
    shownAt: fallbackAt,
  };
}

/** Daybook: closes the browser's persistent notifications whose items are dealt with (all of them with reminders off). */
function sweepWebStanding(enabled: boolean) {
  webEnabled = enabled;
  webSweepSeq++;
  const gone = new Set(enabled ? dealtWith([...webStanding.values()].map((s) => s.record)) : [...webStanding.values()].map((s) => s.record.notice));
  for (const [key, s] of webStanding) {
    if (!gone.has(s.record.notice)) continue;
    webStanding.delete(key);
    s.note?.close();
    closeSwNotification(s.tag);
  }
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    void navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.getNotifications())
      .then((list) => {
        if (!list?.length) return;
        const standingNotes: { note: Notification; record: StandingRecord }[] = [];
        for (const n of list) {
          if (!n.tag?.startsWith('standing:')) continue;
          if (!enabled) {
            n.close();
            continue;
          }
          const record = parseStandingSwNotification(n);
          if (record) standingNotes.push({ note: n, record });
        }
        if (!standingNotes.length) return;
        const swGone = new Set(dealtWith(standingNotes.map((x) => x.record)));
        for (const { note, record } of standingNotes) {
          if (swGone.has(record.notice)) note.close();
        }
      })
      .catch(() => {});
  }
}

/** Daybook: takes down Android's persistent notifications whose items the app's data shows dealt with. */
async function sweepNativeStanding() {
  const { standing } = await NativeReminders.listStanding();
  const notices = dealtWith(standing);
  if (notices.length) await NativeReminders.clearStanding({ notices });
}

/** Daybook: a snoozed reminder of an item done, deleted or moved meanwhile does not ring again. */
async function sweepSnoozed() {
  const { snoozed } = await NativeReminders.listSnoozed();
  const keys = snoozedDealtWith(snoozed);
  if (keys.length) await NativeReminders.clearSnoozed({ keys });
}

export async function showTestNotification() {
  if (isNative) {
    await NativeReminders.testNotification({ delaySeconds: 5, title: t('app.name'), body: t('settings.testNotification') });
    return;
  }
  show(t('app.name'), t('settings.testNotification'));
}

// -----------------------------------------------------------------------------
// Schedulers

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Reminders this page has shown, by key, with when each was due: kept until it can no longer come back (see scheduleWeb). */
const fired = new Map<string, number>();
/** When this page began to set off reminders: a late one is one it set up and missed, not one from before it opened. */
let webSince: number | undefined;

/** How many shown reminders the page keeps track of (for tests). */
export function webFiredCount(): number {
  return fired.size;
}

function scheduleWeb(enabled: boolean) {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  sweepWebStanding(enabled);
  if (!enabled) return;
  const now = new Date();
  webSince ??= now.getTime();
  // One due longer ago than a late one is looked for is never set off again: forgotten.
  for (const [key, at] of fired) if (at < now.getTime() - LATE_MS - 3600000) fired.delete(key);
  for (const r of computeReminders(now, WEB_HORIZON, undefined, Math.min(LATE_MS, Math.max(0, now.getTime() - webSince)))) {
    if (fired.has(r.key)) continue;
    timers.set(
      r.key,
      setTimeout(() => {
        fired.set(r.key, r.at.getTime());
        // Worded now: set up last night, "Tomorrow" is "Today" by the time it shows.
        show(r.title, reminderText(r, new Date()), r);
      }, Math.max(0, r.at.getTime() - Date.now())),
    );
  }
}

/**
 * What each server calendar held when it last synced, or when it was loaded,
 * and when that sync was: 0 when that is not certain, so that the phone keeps
 * what its background refresh knows. `seen` is the account's sync looked at last.
 */
const syncedCopies = new Map<string, { seen: number; at: number; objects: Record<string, RawObject> }>();

/** Looks whether an account has synced since: what its calendars hold now is what the server has. */
function noteSynced() {
  const { accounts, calendars, objects, hydrated } = useData.getState();
  if (!hydrated) return;
  for (const cal of calendars) {
    const account = accounts.find((a) => a.id === cal.accountId);
    if (account?.kind !== 'caldav') continue;
    const seen = account.lastSync ?? 0;
    const known = syncedCopies.get(cal.id);
    if (known?.seen === seen) continue;
    // The sync did not get this calendar: what is here is as old as before.
    if (known && staleCalendars(account.id).includes(cal.id)) {
      known.seen = seen;
      continue;
    }
    // Just loaded, after a sync that did not get everything, or without a copy of this calendar.
    const unsure = !known && (!!account.error || !objects[cal.id]);
    syncedCopies.set(cal.id, { seen, at: unsure ? 0 : seen, objects: objects[cal.id] ?? {} });
  }
}

/**
 * How far this page's copies of the server calendars go. Before the first sync
 * is through, or without a network, the background refresh may know more: the
 * phone then takes only the changed items from here (AppCopy.java).
 */
function appCopies(): Record<string, AppCopy> {
  const { calendars, objects } = useData.getState();
  const waiting = waitingItems();
  const out: Record<string, AppCopy> = {};
  for (const cal of calendars) {
    const synced = syncedCopies.get(cal.id);
    if (!synced) continue;
    const now = objects[cal.id] ?? {};
    const changed = new Set(waiting.get(cal.id));
    for (const url of new Set([...Object.keys(synced.objects), ...Object.keys(now)])) {
      if (synced.objects[url]?.data === now[url]?.data) continue;
      const uid = parseObject(now[url] ?? synced.objects[url])?.uid;
      if (uid) changed.add(uid);
    }
    out[cal.id] = { at: synced.at, changed: [...changed] };
  }
  return out;
}

/** The phone kept what its background refresh knew better: everything is handed over again after the next sync. */
let behind = false;

async function scheduleNative(enabled: boolean) {
  const sets: Record<string, NativeReminder[]> = {};
  // Every calendar gets an entry (possibly empty) so removed reminders are cleared.
  for (const cal of useData.getState().calendars) sets[cal.id] = [];
  if (enabled) {
    // From now on: the native store keeps a late one it has not shown yet
    // itself (ReminderStore.withLate). It knows which it showed, also under
    // the background worker's keys, which are not these.
    for (const r of computeReminders(new Date(), NATIVE_HORIZON_DAYS * 86400000)) sets[r.calendarId].push(toNativeReminder(r));
  }
  // Daybook: the morning summary, one reminder a day (src/daybook/agenda.ts).
  const s = useSettings.getState();
  sets[SUMMARY_SET] = summaryReminders(enabled && s.morningSummary, s.morningSummaryMinutes, new Date());
  const copies = appCopies();
  const reminders = await NativeReminders.setReminders({ sets, enabled, ...(enabled && { copies }) });
  // Daybook: persistent notifications of items dealt with here (done, deleted, turned off) go.
  if (enabled) await sweepNativeStanding().catch(() => {});
  if (enabled) await sweepSnoozed().catch(() => {});
  // Daybook: and the coming days, for the home-screen widget and the summary's text.
  const agenda = await NativeReminders.setAgenda({ items: computeAgenda(new Date()), calendars: agendaCalendars(), clock: s.timeFormat, copies });
  behind = !!reminders.behind || !!agenda.behind;
}

/** Daybook: the calendars with changes waiting to be sent, each with the UIDs of the changed items. */
export function waitingItems(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const e of useOutbox.getState().entries) {
    const uids = out.get(e.calendarId) ?? new Set<string>();
    out.set(e.calendarId, uids);
    const uid = e.uid ?? (e.data ? parseObject({ url: e.url, etag: e.etag, calendarId: e.calendarId, data: e.data })?.uid : undefined);
    if (uid) uids.add(uid);
  }
  return out;
}

/** What the worker was last given, as text: the same again is not sent (it holds the passwords, and every poll came by here). */
let sentConfig = '';

/** Gives the native background worker what it needs to refresh server calendars. */
async function pushSyncConfig() {
  const { accounts, calendars, hydrated } = useData.getState();
  // Passwords are unwrapped while the store loads; a list sent before that
  // would hand the worker accounts it cannot sign in to.
  if (!hydrated) return;
  const enabled = useSettings.getState().notificationsEnabled;
  // Daybook: the copy in the phone's calendar needs the calendars too.
  const phoneCalendar = useSettings.getState().phoneCalendar;
  const { morningSummary, morningSummaryMinutes, myEmails } = useSettings.getState();
  // Daybook: the user's addresses (declined invitations are left out there as here),
  // and the calendars with changes still waiting to be sent: there the worker keeps
  // what the app set, as the server does not have those changes yet.
  const self = selfEmailsByAccount(accounts, myEmails);
  const waiting = waitingItems();
  const config: Parameters<typeof NativeReminders.setSyncConfig>[0]['config'] = {
      enabled,
      phoneCalendar,
      summary: { enabled: enabled && morningSummary, minutes: morningSummaryMinutes },
      horizonDays: NATIVE_HORIZON_DAYS,
      calendars: calendars.flatMap((c) => {
        // Daybook: sent whatever the settings: the home-screen widget is refreshed
        // in the background with reminders off too. They stay in the native vault.
        const account = accounts.find((a) => a.id === c.accountId);
        // The worker speaks CalDAV only; local calendars never change behind our back.
        if (!c.url || account?.kind !== 'caldav' || account.password === undefined) return [];
        return [
          {
            key: c.id,
            name: c.name,
            url: c.url,
            username: account.username ?? '',
            password: account.password,
            visible: true,
            components: c.components,
            color: c.color,
            shown: c.visible,
            readOnly: c.readOnly,
            selfEmails: [...(self.get(c.accountId) ?? [])],
            pending: waiting.has(c.id),
            // When the flag was set: the worker ignores one older than 10 minutes (a page that stopped before its outbox emptied).
            pendingSince: waiting.has(c.id) ? Date.now() : 0,
            // After that these items alone are left as the app set them, however long their changes wait.
            waiting: [...(waiting.get(c.id) ?? [])],
          },
        ];
      }),
  };
  // With changes waiting `pendingSince` is always newer, so it is always sent.
  const text = JSON.stringify(config);
  if (text === sentConfig) return;
  sentConfig = text;
  try {
    await NativeReminders.setSyncConfig({ config });
  } catch (err) {
    sentConfig = '';
    throw err;
  }
}

/** Which calendars exist and which are shown: the copy in the phone's calendar follows a change of it. */
export function visibilityKey(calendars: readonly { id: string; visible: boolean }[]): string {
  return calendars.map((c) => `${c.id}:${c.visible ? 1 : 0}`).join('|');
}

let debounce: ReturnType<typeof setTimeout> | undefined;

/** Recomputes reminders; call whenever data or settings change. */
export function rescheduleReminders() {
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    // Never push before local data is loaded: an empty list would cancel
    // every alarm (including ones from the background worker). Hydration
    // bumps the revision, which calls us again.
    if (!useData.getState().hydrated) return;
    const enabled = useSettings.getState().notificationsEnabled;
    if (isNative) void scheduleNative(enabled).catch((err) => console.warn('Scheduling reminders failed', err));
    else scheduleWeb(enabled);
  }, 1000);
}

/** How often the web app looks whether the computer has slept, in ms. */
const CLOCK_LOOK = 30000;

let sweepTimer: ReturnType<typeof setTimeout> | undefined;

/** Takes away the native notifications of items dealt with elsewhere (as scheduleNative does, without the rest of it). */
function sweepSoon() {
  clearTimeout(sweepTimer);
  sweepTimer = setTimeout(() => {
    if (!useData.getState().hydrated || !useSettings.getState().notificationsEnabled) return;
    void sweepNativeStanding().catch(() => {});
    void sweepSnoozed().catch(() => {});
  }, 1000);
}

/**
 * Starts watching the store and refreshes the schedule hourly. Asking for the
 * notification permission is `startNotificationAccess`'s (lib/notificationAccess.ts).
 */
export function startReminders(): () => void {
  if (isNative) noteSynced();
  rescheduleReminders();
  if (isNative) void pushSyncConfig().catch(() => {});
  // Daybook: the copy in the phone's calendar follows changes made here (a few seconds after the last).
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleCopy = () => {
    if (!isNative || !useSettings.getState().phoneCalendar) return;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => void PhoneCalendar.syncNow().catch(() => {}), 5000);
  };
  /** A sync that brought nothing new still tells which snoozed or standing notifications are out of date (standing.ts). */
  const syncedAt = (accounts: readonly { lastSync?: number }[]) => Math.max(0, ...accounts.map((a) => a.lastSync ?? 0));
  /** The hour came round while the app was off screen (see `hourly`): made up for by the first sync back on screen. */
  let hourMissed = false;
  const unsubData = useData.subscribe((s, prev) => {
    if (isNative && (s.accounts !== prev.accounts || s.hydrated !== prev.hydrated)) noteSynced();
    // Those alone are looked at then: a poll every 30 s must not work out and hand over every reminder again.
    if (isNative && s.accounts !== prev.accounts && syncedAt(s.accounts) !== syncedAt(prev.accounts)) {
      if (hourMissed || behind) {
        hourMissed = false;
        behind = false;
        rescheduleReminders();
      } else sweepSoon();
    }
    if (s.revision !== prev.revision || s.calendars !== prev.calendars) rescheduleReminders();
    // A calendar hidden or shown (or added, removed) reaches the phone's calendar too, not at the next 30-minute run.
    if (s.calendars !== prev.calendars && prev.calendars.length > 0 && visibilityKey(s.calendars) !== visibilityKey(prev.calendars)) scheduleCopy();
    if (isNative && (s.accounts !== prev.accounts || s.calendars !== prev.calendars || s.hydrated !== prev.hydrated)) void pushSyncConfig().catch(() => {});
  });
  const unsubSettings = useSettings.subscribe((s, prev) => {
    if (s.notificationsEnabled !== prev.notificationsEnabled || s.phoneCalendar !== prev.phoneCalendar || s.timeFormat !== prev.timeFormat || s.myEmails !== prev.myEmails || s.morningSummary !== prev.morningSummary || s.morningSummaryMinutes !== prev.morningSummaryMinutes) {
      rescheduleReminders();
      if (isNative) void pushSyncConfig().catch(() => {});
    }
  });
  // Daybook: which calendars have changes waiting decides what the worker may replace.
  let waitingKey = '';
  const unsubOutbox = useOutbox.subscribe((s) => {
    if (!isNative) return;
    const key = [...new Set(s.entries.map((e) => `${e.calendarId} ${e.url}`))].sort().join('\n');
    if (key === waitingKey) return;
    waitingKey = key;
    void pushSyncConfig().catch(() => {});
  });
  const unsubWrites = onServerWrite(scheduleCopy);
  // Daybook: Done on a persistent notification works in the background (TaskDoneWorker). A task
  // completed on the server brings a refresh; one the phone left to the app is done here.
  const native: Promise<{ remove: () => Promise<void> }>[] = [];
  if (isNative) {
    void takePendingDone();
    native.push(NativeReminders.addListener('pendingDone', () => void takePendingDone()));
    native.push(NativeReminders.addListener('tasksChanged', () => void import('./actions').then((a) => a.syncNow(true))));
    native.push(
      CapApp.addListener('resume', () => {
        void takePendingDone();
        // The flags of calendars with waiting changes are brought up to date (or cleared) when the app is back.
        void pushSyncConfig().catch(() => {});
      }),
    );
  }
  const onSwMessage = (event: MessageEvent) => {
    const msg = event.data as { type?: string; cal?: unknown; uid?: unknown; due?: unknown } | null;
    // Kept by the worker: done from there, so that it is taken off once it is through.
    if (msg?.type === 'daybook:done-kept') return void drainSwPendingDone();
    if (msg?.type === 'daybook:open-item') {
      void import('@/daybook/openItem').then((m) => {
        const ref = m.itemRef({ ...msg, start: msg.due });
        if (ref) m.openItem(ref);
      });
      return;
    }
    if (msg?.type !== 'daybook:task-done' || typeof msg.cal !== 'string' || typeof msg.uid !== 'string') return;
    const due = typeof msg.due === 'number' && Number.isFinite(msg.due) ? msg.due : undefined;
    void import('@/daybook/incoming').then((m) => m.taskDone(msg.cal as string, msg.uid as string, due));
  };
  const swContainer = !isNative && typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? navigator.serviceWorker : null;
  swContainer?.addEventListener('message', onSwMessage);
  if (!isNative) void drainSwPendingDone();
  const hourly = setInterval(() => {
    // The app does not sync off screen, the background worker does: what this page
    // holds may be older than what the worker set, and must not replace it.
    // Without a server there is no such worker, and no sync to make up for it.
    if (isNative && document.visibilityState === 'hidden' && syncedAt(useData.getState().accounts)) hourMissed = true;
    else rescheduleReminders();
  }, 3600000);
  // The browser's timers stand still while the computer sleeps, and so do the reminders set with
  // them: when far more time has passed than between two looks, they are set again by the clock.
  let looked = Date.now();
  const clock = isNative
    ? undefined
    : setInterval(() => {
        const since = Date.now() - looked;
        looked += since;
        // A tab in the background is looked at once a minute at best.
        if (since < 0 || since > CLOCK_LOOK + 60000) rescheduleReminders();
      }, CLOCK_LOOK);
  return () => {
    for (const handle of native) void handle.then((h) => h.remove());
    swContainer?.removeEventListener('message', onSwMessage);
    unsubData();
    unsubSettings();
    unsubOutbox();
    unsubWrites();
    clearTimeout(copyTimer);
    clearInterval(hourly);
    clearInterval(clock);
  };
}
