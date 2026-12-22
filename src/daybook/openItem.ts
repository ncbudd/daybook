// Daybook: a tapped reminder opens what it is about: its day in the calendar,
// with the event's details or the task's card on top. From Android's
// IncomingPlugin and from web notifications.
import { isModalOpen } from '@/components/ui/Modal';
import { selfEmailsByAccount } from '@/lib/identity';
import { expandEvent } from '@/lib/ical/events';
import { parseObject } from '@/lib/ical/parse';
import { readTask } from '@/lib/ical/tasks';
import type { Occurrence, Task } from '@/lib/ical/types';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { closeTaskCard, openTaskCard } from './TaskCard';

export interface ItemRef {
  /** The calendar's id. */
  cal: string;
  uid: string;
  /** The event's start or the task's due time the reminder was for (ms). */
  start: number;
}

/** How long an item the app has not downloaded yet is waited for (the background refresh reminded of it). */
const WAIT_MS = 15_000;

const YEARS_100 = 100 * 366 * 86400000;

/** The instance a reminder was for; an event that does not repeat is found wherever it has moved to. */
function findItem({ cal, uid, start }: ItemRef): Occurrence | Task | undefined {
  const { objects, calendars, accounts } = useData.getState();
  const accountId = calendars.find((c) => c.id === cal)?.accountId;
  const self = accountId ? selfEmailsByAccount(accounts, useSettings.getState().myEmails).get(accountId) : undefined;
  let moved: Occurrence | undefined;
  for (const raw of Object.values(objects[cal] ?? {})) {
    const obj = parseObject(raw);
    if (obj?.uid !== uid) continue;
    if (obj.kind === 'task') return readTask(obj);
    if (obj.kind !== 'event') continue;
    try {
      const occ = expandEvent(obj, new Date(start), new Date(start + 1), self).find((o) => o.start.getTime() === start);
      if (occ) return occ;
      const vevents = obj.root.getAllSubcomponents('vevent');
      if (vevents.length === 1 && !['rrule', 'rdate', 'recurrence-id'].some((p) => vevents[0].hasProperty(p))) moved = expandEvent(obj, new Date(start - YEARS_100), new Date(start + YEARS_100), self)[0];
    } catch {
      // Unreadable: its day is shown all the same.
    }
  }
  return moved;
}

const isTask = (item: Occurrence | Task): item is Task => !('busy' in item);

function show(item: Occurrence | Task): void {
  if (isTask(item)) return openTaskCard(item);
  // As a search result opens: a sheet on a phone, near the top elsewhere. After the grid has drawn the day.
  setTimeout(() => useUi.getState().openPopover({ occurrence: item, anchor: { x: window.innerWidth / 2 - 190, y: 120, width: 0, height: 0 } }), 50);
}

/** Where the calendar is, to tell whether the user went on meanwhile. */
const place = () => {
  const { view, date, settings, searchOpen, popover, quickCreate } = useUi.getState();
  return [view, date.getTime(), settings, searchOpen, !!popover, !!quickCreate].join();
};

let stopWaiting = () => {};

/** Opens the item of a reminder. Something being written is left as it is: only the app comes forward then. */
export function openItem(ref: ItemRef, wait = WAIT_MS): void {
  stopWaiting();
  const ui = useUi.getState();
  if (isModalOpen() || ui.quickCreate?.title) return;
  ui.closeSettings();
  ui.setSearch(false);
  ui.openQuickCreate(null);
  closeTaskCard();
  const item = findItem(ref);
  const day = item && !isTask(item) ? item.start : new Date(ref.start);
  ui.goTo(day, ui.view === 'year' || ui.view === 'agenda' ? 'week' : ui.view);
  if (item) return show(item);

  const here = place();
  const unsubscribe = useData.subscribe((s, prev) => {
    if (s.objects === prev.objects) return;
    const found = findItem(ref);
    if (!found) return;
    stopWaiting();
    if (place() === here && !isModalOpen()) show(found);
  });
  const timer = setTimeout(() => stopWaiting(), wait);
  stopWaiting = () => {
    unsubscribe();
    clearTimeout(timer);
    stopWaiting = () => {};
  };
}

/** `ref` as it came from outside the page, when it names an item. */
export function itemRef(ref: { cal?: unknown; uid?: unknown; start?: unknown }): ItemRef | null {
  const { cal, uid, start } = ref;
  if (typeof cal !== 'string' || !cal || typeof uid !== 'string' || !uid) return null;
  return typeof start === 'number' && Math.abs(start) <= 8.64e15 ? { cal, uid, start } : null;
}
