// Daybook: the next event as "Dentist in 25 min" for the header and the tab
// title (ENH-15). The name goes through the same `shownTitle` as the grids,
// so a hidden event stays "Hidden event" and a private name never reaches
// the tab title.
import type { TFunction } from '@/i18n';
import type { Occurrence } from './ical/types';
import { shownTitle } from './hidden';

/** How far ahead an event is announced: beyond this the countdown is not shown. */
export const NEXT_EVENT_HORIZON_MIN = 6 * 60;

/**
 * The event to count down to: the first timed event that has not ended and
 * starts within the horizon (one under way counts, until it ends). All-day
 * events, cancelled ones and declined ones are skipped.
 */
export function pickNextEvent(occurrences: readonly Occurrence[], now: Date, horizonMin = NEXT_EVENT_HORIZON_MIN): Occurrence | null {
  const limit = now.getTime() + horizonMin * 60000;
  let best: Occurrence | null = null;
  for (const o of occurrences) {
    if (o.allDay || o.status === 'CANCELLED' || o.selfStatus === 'DECLINED') continue;
    if (o.end.getTime() <= now.getTime() || o.start.getTime() > limit) continue;
    if (!best || o.start.getTime() < best.start.getTime()) best = o;
  }
  return best;
}

/** "now", "in 25 min", "in 2 h", "in 1 h 5 min" for the time left until `start`; whole minutes, rounded up. */
export function countdownText(start: Date, now: Date, t: TFunction): string {
  const minutes = Math.ceil((start.getTime() - now.getTime()) / 60000);
  if (minutes <= 0) return t('next.now');
  if (minutes < 60) return t('next.inMinutes', { n: minutes });
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? t('next.inHours', { h }) : t('next.inHoursMinutes', { h, m });
}

export interface NextEventLabel {
  title: string;
  countdown: string;
  /** "Dentist in 25 min". */
  text: string;
}

/** The label of the next event, or null when there is none to show. */
export function nextEventLabel(occurrences: readonly Occurrence[], now: Date, t: TFunction): NextEventLabel | null {
  const next = pickNextEvent(occurrences, now);
  if (!next) return null;
  const title = shownTitle(next, t);
  const countdown = countdownText(next.start, now, t);
  return { title, countdown, text: t('next.label', { title, when: countdown }) };
}
