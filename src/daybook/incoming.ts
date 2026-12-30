// Daybook: calendar files and links opened with Daybook.
//   - An .ics file (an invitation attached to an email, a downloaded event):
//     the "Add to calendar" sheet (AddFromFile.tsx) shows what is in it and
//     adds it to a calendar of your choice.
//   - A webcal:// link (a calendar to subscribe to): the subscription dialog,
//     filled in.
// They come from Android (IncomingPlugin: "Open with Daybook", a tapped
// link), from the installed web app (the manifest's file and protocol
// handlers), or from a ?webcal= start URL.
import { create } from 'zustand';
import { useUi } from '@/store/ui';
import { openNewTask, openPrefilledEvent, startNewEvent, toggleTask, type EventPrefill } from '@/lib/actions';
import { staleCalendars, useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { parseObject } from '@/lib/ical/parse';
import { readTask } from '@/lib/ical/tasks';
import type { Task } from '@/lib/ical/types';
import type { DoneOutcome } from '@/lib/pendingDone';
import { itemRef, openItem } from './openItem';

export type Incoming =
  | { kind: 'ics'; text: string; name?: string }
  | { kind: 'webcal'; url: string }
  /** The widget's +, and the launcher icon's shortcuts. */
  | { kind: 'action'; action: 'new-event' | 'new-task' | 'open-today' | 'open-tasks' }
  /** A day tapped in the widget (its local midnight, ms), or content://com.android.calendar/time/<ms>. */
  | { kind: 'action'; action: 'open-day'; day: number }
  /** A tapped reminder, or a row of the widget: its event or task (openItem.ts). */
  | { kind: 'action'; action: 'open-item'; cal: string; uid: string; start: number; day?: number }
  /** Another app's new calendar event ("Add to calendar" on a date in a message): the editor, filled in. */
  | ({ kind: 'new-event' } & EventPrefill);

/** The open task `uid` of calendar `cal`, as the app has it now. */
function findTask(cal: string, uid: string): Task | undefined {
  for (const raw of Object.values(useData.getState().objects[cal] ?? {})) {
    const obj = parseObject(raw);
    if (obj?.kind !== 'task' || obj.uid !== uid) continue;
    return readTask(obj);
  }
  return undefined;
}

/** Daybook: the day a widget's row was tapped on, in the day view. */
function openDay(day: Date) {
  useUi.getState().goTo(day, 'day');
}

/** How long Done waits for a task the app has not downloaded yet (the background refresh showed it). */
const DONE_WAIT_MS = 60_000;

/**
 * Daybook: marks the task of a persistent notification done, with the usual
 * Undo, once the app's data is loaded: one whose Done the phone could not
 * finish itself (a calendar kept on the device, a rule it does not know; reminders.ts). A task that a sync is still bringing is
 * waited for; one that is already done (or has moved on to its next date) is
 * left alone.
 */
export function taskDone(cal: string, uid: string, due?: number, wait = DONE_WAIT_MS): Promise<boolean> {
  return taskDoneOutcome(cal, uid, due, wait).then((outcome) => outcome === 'done');
}

/**
 * As taskDone, saying what became of it (src/lib/pendingDone.ts): `done`,
 * `already` (done before, or moved on), `missing` (not found in time) or
 * `failed` (the change did not go through).
 */
export function taskDoneOutcome(cal: string, uid: string, due?: number, wait = DONE_WAIT_MS, at?: number): Promise<DoneOutcome> {
  return new Promise((resolve) => {
    let finished = false;
    let unsubscribe = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (outcome: DoneOutcome) => {
      if (finished) return;
      finished = true;
      unsubscribe();
      clearTimeout(timer);
      resolve(outcome);
    };
    const isGoneForGood = () => {
      const { hydrated, calendars, accounts, syncing } = useData.getState();
      if (!hydrated) return false;
      const calendar = calendars.find((c) => c.id === cal);
      if (!calendar) {
        const acc = accounts.find((a) => a.id === cal.split('|')[0]);
        if (acc?.kind === 'caldav' && (syncing[acc.id] || (at !== undefined && (acc.lastSync ?? 0) <= at))) return false;
        return true;
      }
      const account = accounts.find((a) => a.id === calendar.accountId);
      if (!account) return false;
      if (account.kind !== 'caldav') return true;
      if (at !== undefined && !syncing[account.id] && (account.lastSync ?? 0) > at && !staleCalendars(account.id).includes(cal)) return true;
      return false;
    };
    /** Not synced since the tap: the notification may show a date the task has been given elsewhere, which the app has yet to download. */
    const behind = () => {
      const { calendars, accounts } = useData.getState();
      const account = accounts.find((a) => a.id === calendars.find((c) => c.id === cal)?.accountId);
      return at !== undefined && account?.kind === 'caldav' && ((account.lastSync ?? 0) <= at || staleCalendars(account.id).includes(cal));
    };
    const attempt = () => {
      if (!useData.getState().hydrated) return;
      const task = findTask(cal, uid);
      if (!task) {
        if (isGoneForGood()) return finish('already');
        return;
      }
      const otherDate = due !== undefined && task.due?.getTime() !== due;
      if (!task.completed && otherDate && behind()) return;
      if (task.completed || otherDate) {
        useUi.getState().toast('That task is already done.', 'info');
        return finish('already');
      }
      finished = true;
      unsubscribe();
      clearTimeout(timer);
      // A change that fails is tried again on the next start, never left waiting forever.
      void toggleTask(task).then(
        (ok) => resolve(ok ? 'done' : 'failed'),
        () => resolve('failed'),
      );
    };
    timer = setTimeout(() => {
      if (finished) return;
      // One that is there but waits for a sync stays queued, and is no error.
      if (!findTask(cal, uid)) useUi.getState().toast('Daybook could not find that task to mark it done.', 'error');
      finish('missing');
    }, wait);
    unsubscribe = useData.subscribe((s, prev) => {
      if (s.revision !== prev.revision || s.hydrated !== prev.hydrated || s.calendars !== prev.calendars || s.accounts !== prev.accounts || s.syncing !== prev.syncing) attempt();
    });
    attempt();
  });
}

interface IncomingState {
  ics: { text: string; name?: string } | null;
  /** A feed to subscribe to, waiting for the choice: in Fastmail, or on this device. */
  feed: string | null;
  /** The address for the subscription dialog to start with (taken once). */
  subscriptionUrl: string | null;
}

export const useIncoming = create<IncomingState>(() => ({ ics: null, feed: null, subscriptionUrl: null }));

/** webcal://host/feed.ics → https://host/feed.ics; anything else that is not http(s) → null. */
export function feedUrl(link: string): string | null {
  const text = link.trim();
  const m = /^webcals?:\/\/(.+)$/i.exec(text);
  const candidate = m ? `https://${m[1]}` : text;
  try {
    const u = new URL(candidate);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** The largest calendar file taken in (an invitation is a few kB; a whole calendar a few MB). */
export const MAX_ICS_BYTES = 10 * 1024 * 1024;

export function handleIncoming(item: Incoming): void {
  // The widget's + (AgendaWidgetProvider.java): a new event, as the + in the app makes one.
  if (item.kind === 'action') {
    if (item.action === 'new-event') startNewEvent();
    else if (item.action === 'new-task') openNewTask();
    else if (item.action === 'open-today') openDay(new Date());
    else if (item.action === 'open-tasks') useSettings.getState().update({ tasksPanelOpen: true });
    else if (item.action === 'open-day' && typeof item.day === 'number' && Number.isFinite(item.day)) openDay(new Date(item.day));
    else if (item.action === 'open-item') {
      const ref = itemRef(item);
      if (ref) openItem(ref);
    }
    return;
  }
  if (item.kind === 'new-event') {
    openPrefilledEvent(item);
    return;
  }
  if (item.kind === 'ics') {
    if (!/BEGIN:VCALENDAR/i.test(item.text) || item.text.length > MAX_ICS_BYTES) {
      useUi.getState().toast('That file is not a calendar file Daybook can read.', 'error');
      return;
    }
    useIncoming.setState({ ics: { text: item.text, name: item.name } });
    return;
  }
  const url = feedUrl(item.url);
  if (!url) {
    useUi.getState().toast('That calendar link is not one Daybook can subscribe to.', 'error');
    return;
  }
  useIncoming.setState({ feed: url });
}

/** "Only on this device": the subscription dialog, filled in. */
export function subscribeHere(url: string): void {
  useIncoming.setState({ feed: null, subscriptionUrl: url });
  useUi.getState().openSubscriptionDialog(true);
}

/** The subscription dialog's starting address, once. */
export function takeSubscriptionUrl(): string {
  const url = useIncoming.getState().subscriptionUrl ?? '';
  if (url) useIncoming.setState({ subscriptionUrl: null });
  return url;
}

export function closeIncomingFile(): void {
  useIncoming.setState({ ics: null });
}
