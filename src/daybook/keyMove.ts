// Daybook: moving and resizing an event with the keyboard (ENH-7), for a
// focused event in the time grid (and, by days, in the month view):
//   Alt+↑ / Alt+↓          earlier / later by the grid's step (15 minutes)
//   Alt+← / Alt+→          a day earlier / later, at the same time on the clock
//   Shift+Alt+↑ / ↓        ends 15 minutes earlier / later
// A burst of presses is one change: each press moves a preview and says
// where the event goes (through the toasts' live region); a moment after the
// last one the move is saved once, through moveOccurrence, which asks the
// usual question for a repeating event (this / this and following / all)
// exactly as a drag does, and offers Undo. Escape drops a move not saved yet.
import { addDays, addMinutes } from 'date-fns';
import { create } from 'zustand';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { resolveLang, t } from '@/i18n';
import { makeFormatter } from '@/hooks/useFormat';
import { isSameDay } from '@/lib/date';
import { moveOccurrence } from '@/lib/actions';
import type { Occurrence } from '@/lib/ical/types';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { announce } from './announce';

/** The time grid's step (TimeGridView's SNAP). */
export const KEY_STEP_MIN = 15;
/** How long after the last press the move is saved. */
export const KEY_MOVE_SETTLE_MS = 800;

/** Steps of one or more presses: of KEY_STEP_MIN for `minutes` and `resize`, of days for `days`. */
export interface KeySteps {
  minutes: number;
  days: number;
  resize: number;
}

export const NO_STEPS: KeySteps = { minutes: 0, days: 0, resize: 0 };

/**
 * What a key press asks for, or null when it is no move: Alt with an arrow,
 * Shift+Alt with ↑/↓ for the end. With Ctrl or Meta it is something else (a
 * browser's or the system's). `byWeek`: ↑/↓ move by a week (the month view,
 * which has no times).
 */
export function keyStepOf(e: Pick<KeyboardEvent, 'key' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>, byWeek = false): KeySteps | null {
  if (!e.altKey || e.ctrlKey || e.metaKey) return null;
  const vertical = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
  const horizontal = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
  if (horizontal) return e.shiftKey ? null : { ...NO_STEPS, days: horizontal };
  if (!vertical) return null;
  if (byWeek) return e.shiftKey ? null : { ...NO_STEPS, days: vertical * 7 };
  return e.shiftKey ? { ...NO_STEPS, resize: vertical } : { ...NO_STEPS, minutes: vertical };
}

export function addSteps(a: KeySteps, b: KeySteps): KeySteps {
  return { minutes: a.minutes + b.minutes, days: a.days + b.days, resize: a.resize + b.resize };
}

/**
 * Where an event from `start` to `end` goes after `steps`. Days are counted
 * on the calendar, so the event keeps its time on the clock across a change
 * of the clocks (a 9:00 meeting moved over the night the clocks change still
 * starts at 9:00); minutes are exact time. The end moves with the start and
 * then by `resize`, never to less than one step after the start. An all-day
 * event moves by days only.
 */
export function movedTimes(start: Date, end: Date, allDay: boolean, steps: KeySteps, step = KEY_STEP_MIN): { start: Date; end: Date } {
  let s = addDays(start, steps.days);
  let e = addDays(end, steps.days);
  if (allDay) return { start: s, end: e };
  s = addMinutes(s, steps.minutes * step);
  e = addMinutes(e, steps.minutes * step);
  if (steps.resize) {
    const resized = addMinutes(e, steps.resize * step);
    e = resized.getTime() - s.getTime() < step * 60000 ? addMinutes(s, step) : resized;
  }
  return { start: s, end: e };
}

/** The move shown while keys are pressed: the event's key and where it goes. */
export interface KeyMovePreview {
  key: string;
  occ: Occurrence;
  start: Date;
  end: Date;
  allDay: boolean;
}
export const useKeyMovePreview = create<{ preview: KeyMovePreview | null }>(() => ({ preview: null }));

let pending: { occ: Occurrence; steps: KeySteps; timer: ReturnType<typeof setTimeout> } | null = null;

function formatter() {
  const s = useSettings.getState();
  return makeFormatter(resolveLang(s), s.timeFormat);
}

/** What a press says: where the event goes now. */
export function describeMove(start: Date, end: Date, allDay: boolean, resized: boolean): string {
  const fmt = formatter();
  if (resized) return t('move.endsAt', { time: fmt.time(end) });
  const day = fmt.date(start, { weekday: 'short', month: 'short', day: 'numeric' });
  if (allDay) return t('move.movedTo', { when: day });
  const time = isSameDay(start, end) ? fmt.timeRange(start, end) : `${fmt.time(start)} – ${fmt.date(end, { weekday: 'short' })} ${fmt.time(end)}`;
  return t('move.movedTo', { when: `${day}, ${time}` });
}

/** Puts the focus back on the event once it is drawn again (in another day's column, after a scope question). */
function refocus(key: string) {
  const find = () => [...document.querySelectorAll<HTMLElement>('[data-occ],[data-keymove]')].find((el) => el.dataset.occ === key || el.dataset.keymove === key);
  requestAnimationFrame(() => requestAnimationFrame(() => find()?.focus({ preventScroll: false })));
}

/** Saves the move waiting, if any: one write for the whole burst of presses. False when it was not saved (refused, or the question was cancelled). */
export async function flushKeyMove(): Promise<boolean> {
  const p = pending;
  if (!p) return true;
  clearTimeout(p.timer);
  pending = null;
  useKeyMovePreview.setState({ preview: null });
  const { start, end } = movedTimes(p.occ.start, p.occ.end, p.occ.allDay, p.steps);
  if (start.getTime() === p.occ.start.getTime() && end.getTime() === p.occ.end.getTime()) return true;
  const moved = await moveOccurrence(p.occ, start, end, p.occ.allDay);
  refocus(p.occ.key);
  return moved;
}

/** Drops a move not saved yet (Escape). True when there was one. */
export function cancelKeyMove(): boolean {
  if (!pending) return false;
  clearTimeout(pending.timer);
  pending = null;
  useKeyMovePreview.setState({ preview: null });
  return true;
}

/** One press for `occ`. A press for another event saves the move of the first. */
export function keyMove(occ: Occurrence, steps: KeySteps): void {
  const calendar = useData.getState().calendars.find((c) => c.id === occ.calendarId);
  if (calendar?.readOnly) {
    useUi.getState().toast(t('event.readOnly'), 'error');
    return;
  }
  if (pending && pending.occ.key !== occ.key) void flushKeyMove();
  if (pending) clearTimeout(pending.timer);
  const total = addSteps(pending?.steps ?? NO_STEPS, steps);
  const { start, end } = movedTimes(occ.start, occ.end, occ.allDay, total);
  pending = { occ, steps: total, timer: setTimeout(() => void flushKeyMove(), KEY_MOVE_SETTLE_MS) };
  useKeyMovePreview.setState({ preview: { key: occ.key, occ, start, end, allDay: occ.allDay } });
  announce(describeMove(start, end, occ.allDay, steps.resize !== 0));
}

/**
 * The chip's key handler: true when the press was a move (it is then taken,
 * so the page does not scroll and the period does not change).
 */
export function handleKeyMove(e: ReactKeyboardEvent, occ: Occurrence, opts: { byWeek?: boolean; resizable?: boolean } = {}): boolean {
  if (e.key === 'Escape' && pending?.occ.key === occ.key) {
    e.preventDefault();
    e.stopPropagation();
    return cancelKeyMove();
  }
  const steps = keyStepOf(e, opts.byWeek);
  if (!steps) return false;
  e.preventDefault();
  e.stopPropagation();
  // An all-day event has no times to move by; one that cannot be resized here is not.
  if (occ.allDay && (steps.minutes || steps.resize)) return true;
  if (steps.resize && opts.resizable === false) return true;
  keyMove(occ, steps);
  return true;
}
