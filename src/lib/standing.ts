// Daybook: which persistent notifications on screen (src/lib/persistent.ts)
// may go, judged from the app's own data. Used for Android's
// (RemindersPlugin.listStanding / clearStanding) and for the browser's.
import { staleCalendars, useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import ICAL from 'ical.js';
import { expandEvent, selfStatusOf } from './ical/events';
import { parseObject, type ParsedObject } from './ical/parse';
import { readTask } from './ical/tasks';
import { selfEmailsByAccount } from './identity';
import { readPersistent, standingToken } from './persistent';

/** A persistent notification on screen. */
export interface StandingRecord {
  /** Android's notification id; the browser's own number. */
  notice: number;
  /** The calendar's id. */
  cal: string;
  uid: string;
  /** standingToken() of the item. */
  token: string;
  task: boolean;
  /** When it was first shown (ms). */
  shownAt: number;
}

/** A snoozed reminder still to ring (Android: RemindersPlugin.listSnoozed). */
export interface SnoozedRecord {
  key: string;
  cal: string;
  uid: string;
  /** The event's start or the task's due time when it was snoozed (ms). */
  start: number;
  task: boolean;
  /** That time follows the wall clock, so another one may only mean another time zone. */
  floating: boolean;
  snoozedAt: number;
}

/**
 * Whether what the app has of a calendar is newer than `at`: it was brought up
 * to date since. A calendar the last sync could not read is behind, whatever
 * the account says. One kept on the device changes only here.
 */
function knownSince(cal: Calendar, at: number): boolean {
  const account = useData.getState().accounts.find((a) => a.id === cal.accountId);
  return account?.kind !== 'caldav' || ((account.lastSync ?? 0) > at && !staleCalendars(account.id).includes(cal.id));
}

/** Whether the item itself says it was changed after `at`: the app has that change, up to date or not. */
function changedSince(obj: ParsedObject, at: number): boolean {
  return obj.root.getAllSubcomponents().some((c) => {
    const changed = c.getFirstPropertyValue('last-modified');
    return changed instanceof ICAL.Time && changed.toJSDate().getTime() > at;
  });
}

/**
 * The keys of the snoozed reminders whose item is done, cancelled, declined,
 * moved to another time or deleted. The last two only count once the app knows
 * more than the background refresh did that rang: it may show a time, or an
 * item, that the app has yet to download.
 */
export function snoozedDealtWith(records: readonly SnoozedRecord[]): string[] {
  const { accounts, calendars, objects, hydrated } = useData.getState();
  if (!hydrated || !records.length) return [];
  const self = selfEmailsByAccount(accounts, useSettings.getState().myEmails);
  const wanted = (r: SnoozedRecord, obj: ParsedObject, cal: Calendar): boolean => {
    const own = self.get(cal.accountId);
    const behind = () => !knownSince(cal, r.snoozedAt) && !changedSince(obj, r.snoozedAt);
    try {
      if (obj.kind === 'task') {
        const task = readTask(obj);
        return !!task && !task.completed && task.status !== 'CANCELLED' && !!task.due && (r.floating || task.due.getTime() === r.start || behind());
      }
      // A day either way covers every change of time zone.
      const margin = r.floating ? 86_400_000 : 60_000;
      const then = expandEvent(obj, new Date(r.start - margin), new Date(r.start + margin), own).filter((o) => r.floating || o.start.getTime() === r.start);
      return then.length ? then.some((o) => o.status !== 'CANCELLED' && o.selfStatus !== 'DECLINED') : behind();
    } catch {
      return true;
    }
  };
  return records
    .filter((r) => {
      const cal = calendars.find((c) => c.id === r.cal);
      if (!cal) return true;
      const itemsIn = (c: Calendar) => Object.values(objects[c.id] ?? {}).flatMap((raw) => parseObject(raw) ?? []).filter((o) => o.uid === r.uid);
      const items = itemsIn(cal);
      if (items.length) return !items.some((o) => wanted(r, o, cal));
      // Moved to another calendar it is still the same item.
      if (calendars.some((c) => c !== cal && itemsIn(c).some((o) => wanted(r, o, c)))) return false;
      return knownSince(cal, r.snoozedAt);
    })
    .map((r) => r.key);
}

function masterOf(obj: ParsedObject) {
  const events = obj.root.getAllSubcomponents('vevent');
  return events.find((c) => !c.hasProperty('recurrence-id')) ?? events[0];
}

/**
 * The tokens of the items in a calendar that still want their persistent
 * notification, and every item there by its UID.
 */
function calendarState(calendarId: string, self: ReadonlySet<string> | undefined): { outstanding: Set<string>; items: Map<string, ParsedObject> } {
  const outstanding = new Set<string>();
  const items = new Map<string, ParsedObject>();
  for (const raw of Object.values(useData.getState().objects[calendarId] ?? {})) {
    const obj = parseObject(raw);
    if (!obj) continue;
    items.set(obj.uid, obj);
    try {
      if (obj.kind === 'event') {
        const master = masterOf(obj);
        if (!master || !readPersistent(master)) continue;
        const cancelled = String(master.getFirstPropertyValue('status') ?? '').toUpperCase() === 'CANCELLED';
        if (!cancelled && selfStatusOf(master, self) !== 'DECLINED') outstanding.add(standingToken(obj.uid));
      } else if (obj.kind === 'task') {
        const task = readTask(obj);
        if (task?.persistent && !task.completed && task.status !== 'CANCELLED' && task.due) outstanding.add(standingToken(task.uid, task.due.getTime()));
      }
    } catch {
      // An item that cannot be read says nothing either way.
    }
  }
  return { outstanding, items };
}

/**
 * The records whose items are dealt with: the task done (or moved on to its
 * next date), the event cancelled or declined, the item no longer persistent,
 * or its calendar removed. An item changed here since the notification came
 * counts at once; one that is missing, or was like that before, only once its
 * calendar was brought up to date: the background refresh can show an item, or
 * a change of one, that the app has not downloaded yet.
 */
export function dealtWith(records: readonly StandingRecord[]): number[] {
  const { accounts, calendars, hydrated } = useData.getState();
  if (!hydrated || !records.length) return [];
  const self = selfEmailsByAccount(accounts, useSettings.getState().myEmails);
  const states = new Map<string, ReturnType<typeof calendarState>>();
  const out: number[] = [];
  for (const r of records) {
    const cal = calendars.find((c) => c.id === r.cal);
    if (!cal) {
      out.push(r.notice);
      continue;
    }
    let state = states.get(cal.id);
    if (!state) states.set(cal.id, (state = calendarState(cal.id, self.get(cal.accountId))));
    if (state.outstanding.has(r.token)) continue;
    const item = state.items.get(r.uid);
    if (knownSince(cal, r.shownAt) || (item && changedSince(item, r.shownAt))) out.push(r.notice);
  }
  return out;
}
