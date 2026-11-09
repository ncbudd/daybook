// Daybook: which persistent notifications on screen (src/lib/persistent.ts)
// may go, judged from the app's own data. Used for Android's
// (RemindersPlugin.listStanding / clearStanding) and for the browser's.
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { selfStatusOf } from './ical/events';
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

function masterOf(obj: ParsedObject) {
  const events = obj.root.getAllSubcomponents('vevent');
  return events.find((c) => !c.hasProperty('recurrence-id')) ?? events[0];
}

/**
 * The tokens of the items in a calendar that still want their persistent
 * notification, and the UIDs of every item there.
 */
function calendarState(calendarId: string, self: ReadonlySet<string> | undefined): { outstanding: Set<string>; uids: Set<string> } {
  const outstanding = new Set<string>();
  const uids = new Set<string>();
  for (const raw of Object.values(useData.getState().objects[calendarId] ?? {})) {
    const obj = parseObject(raw);
    if (!obj) continue;
    uids.add(obj.uid);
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
  return { outstanding, uids };
}

/**
 * The records whose items are dealt with: the task done (or moved on to its
 * next date), the event cancelled or declined, the item no longer persistent,
 * or its calendar removed. An item missing altogether counts only once its
 * account was brought up to date after the notification came: the background
 * refresh can show one the app has not downloaded yet.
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
    if (state.uids.has(r.uid)) {
      out.push(r.notice);
      continue;
    }
    // A calendar kept on the device changes only here: what is missing was deleted.
    const account = accounts.find((a) => a.id === cal.accountId);
    if (account?.kind !== 'caldav' || (account.lastSync ?? 0) > r.shownAt) out.push(r.notice);
  }
  return out;
}
