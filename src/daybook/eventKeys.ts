// Daybook: keys for the event (or task) the keyboard is on.
//   E edits it, Delete or Backspace deletes it (after the usual question).
//   J / K (and the arrows, on a keyboard phone) go from one to the next.
// "On" is the browser's own focus: the outline shows it, Enter opens it, and
// Alt+arrows move it (keyMove.ts) without anything more to keep in step.
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { currentOccurrence } from '@/hooks/useCalendarData';
import { deleteOccurrence, formOpen, openEditEvent } from '@/lib/actions';
import type { Occurrence } from '@/lib/ical/types';
import { useData } from '@/store/data';
import { useUi } from '@/store/ui';
import { cancelKeyMove, flushKeyMove, useKeyMovePreview } from './keyMove';

/** What J and K stop at: events, and the titles of tasks. */
const STOPS = '[data-occ], [data-task] button:not([role="checkbox"]), [data-agenda-task] button:not([role="checkbox"])';

/** Events and tasks on the page, in order; the pages beside it are not among them. */
const stopsOn = (main: Element, which = STOPS) => [...main.querySelectorAll<HTMLElement>(which)].filter((el) => !el.closest('[data-pager-peer]'));

/** Deletes the event the keyboard is on. Once it has gone the keyboard is on the next one, not back at the top of the page. */
export async function deleteAndGoOn(occ: Occurrence): Promise<void> {
  // The month's chips on a computer carry the event's key under another name.
  const list = () => [...document.querySelectorAll('main')].flatMap((main) => stopsOn(main, `${STOPS}, [data-keymove]`));
  const isOn = (el: HTMLElement) => (el.dataset.occ ?? el.dataset.keymove) === occ.key;
  const before = list();
  const active = document.activeElement as HTMLElement;
  const at = isOn(active) ? before.indexOf(active) : before.findIndex(isOn);
  await deleteOccurrence(occ);
  if (at < 0) return;
  requestAnimationFrame(() => {
    if (before[at].isConnected || document.activeElement !== document.body) return;
    const left = list();
    (left[at] ?? left[at - 1])?.focus({ preventScroll: true });
  });
}

/** An event chip's own keys. True when the press was one of them. */
export function handleEventKeys(e: ReactKeyboardEvent, occ: Occurrence): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  const edit = e.key.toLowerCase() === 'e';
  if (!edit && e.key !== 'Delete' && e.key !== 'Backspace') return false;
  // The details of another event are open (found with the search, say): the keys are for that one (app/useShortcuts.ts).
  const shown = useUi.getState().popover;
  if (shown && shown.occurrence.key !== occ.key) return false;
  if (useData.getState().calendars.find((c) => c.id === occ.calendarId)?.readOnly) return false;
  e.preventDefault();
  // Moved with the arrows a moment ago and not saved yet: saved before it is edited, dropped when it is deleted.
  const { preview } = useKeyMovePreview.getState();
  const moving = preview !== null && preview.key === occ.key;
  if (edit) {
    // The save may take a while: a form opened meanwhile, with something typed in it perhaps, stays.
    if (moving) void flushKeyMove().then((moved) => moved && !formOpen() && openEditEvent(currentOccurrence(occ) ?? occ));
    else openEditEvent(occ);
  } else {
    if (moving) cancelKeyMove();
    void deleteAndGoOn(occ);
  }
  return true;
}

function onScreen(el: HTMLElement, box: DOMRect): boolean {
  const r = el.getBoundingClientRect();
  return r.bottom > box.top + 4 && r.top < box.bottom - 4;
}

/**
 * Moves the focus to the next (1) or previous (-1) event. With none focused it
 * starts at the first (or last) one on screen, a timed one before the all-day
 * ones above the hours. False when there is none further.
 */
export function selectEvent(dir: 1 | -1): boolean {
  const main = document.querySelector('main');
  if (!main) return false;
  const stops = stopsOn(main);
  const at = stops.indexOf(document.activeElement as HTMLElement);
  let next: HTMLElement | undefined;
  if (at >= 0) next = stops[at + dir];
  else {
    const box = main.getBoundingClientRect();
    const seen = stops.filter((el) => onScreen(el, box));
    const timed = seen.filter((el) => !el.closest('[data-all-day]'));
    const from = timed.length ? timed : seen.length ? seen : stops;
    next = dir === 1 ? from[0] : from[from.length - 1];
  }
  if (!next) return false;
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: 'nearest' });
  return true;
}
