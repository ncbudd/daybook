// Daybook: travel time (ENH-9), the manual kind: how long it takes to get to
// an event, chosen per event in the editor. No routing service is asked.
//
// X-DAYBOOK-TRAVEL:<minutes> on the VEVENT, named like the app's other
// properties (X-DAYBOOK-PERSISTENT, X-DAYBOOK-HIDDEN; items saved by earlier
// versions carry X-PATRYKPRO-TRAVEL, read as well and dropped on save). Unlike those it is
// an ordinary property of each VEVENT, like LOCATION: an override (a moved
// instance) carries its own, "all events" brings a change to the overrides
// that still had the series' value, and "this and following" copies it onto
// the new series. Other clients keep it as they keep any X- property, and do
// not show it.
//
// The time grid draws it as a hatched block before the event, and a "Leave
// now" reminder fires at the start minus the travel time: in the web app
// (src/lib/reminders.ts) and in Android's background refresh
// (ReminderSyncWorker.leaveNowReminder), by the same rules (`leaveNowAt`).
import type ICAL from 'ical.js';
import { firstValue, LEGACY_TRAVEL } from './ical/xprops';

export const TRAVEL_PROPERTY = 'x-daybook-travel';

/** The choices of the editor's select; anything else in between is "Custom". */
export const TRAVEL_PRESETS = [15, 30, 45, 60] as const;

/** The longest travel time taken (12 hours): a longer one is no trip to an event, and a "day before" reminder is what that wants. */
export const MAX_TRAVEL_MINUTES = 720;

/** Whole minutes from 1 to MAX_TRAVEL_MINUTES as written ("30", " 45 "), else undefined. As ReminderSyncWorker.travelMinutes. */
export function parseTravel(value: unknown): number | undefined {
  if (value == null) return undefined;
  const text = String(value).trim();
  if (!/^\d{1,4}$/.test(text)) return undefined;
  const minutes = Number(text);
  return minutes >= 1 && minutes <= MAX_TRAVEL_MINUTES ? minutes : undefined;
}

/** A travel time the app keeps: whole minutes in range, else none. */
export function cleanTravel(minutes: number | undefined): number | undefined {
  if (minutes === undefined || !Number.isFinite(minutes)) return undefined;
  return parseTravel(String(Math.round(minutes)));
}

/** The travel time of a VEVENT, in minutes, or undefined. */
export function readTravel(comp: ICAL.Component): number | undefined {
  return parseTravel(firstValue(comp, TRAVEL_PROPERTY, LEGACY_TRAVEL));
}

/** Writes (or, when none, removes) the property. A value the app cannot read stays as written while `minutes` is unset and it was not changed. */
export function writeTravel(comp: ICAL.Component, minutes: number | undefined) {
  const clean = cleanTravel(minutes);
  if (clean === undefined) {
    // Only an unreadable value of another client is left as it is: removing a readable one is the user's choice of "None".
    if (readTravel(comp) !== undefined) {
      comp.removeAllProperties(TRAVEL_PROPERTY);
      comp.removeAllProperties(LEGACY_TRAVEL);
    }
    return;
  }
  comp.removeAllProperties(LEGACY_TRAVEL);
  comp.updatePropertyWithValue(TRAVEL_PROPERTY, String(clean));
}

/**
 * When the "Leave now" reminder of an instance fires, or null when it has
 * none: an all-day event, no travel time, or one of its reminders already
 * fires at that moment (`offsets`: its reminders' minutes before the start,
 * as many as fire). The same rule as ReminderSyncWorker.leaveNowAt.
 */
export function leaveNowAt(start: Date, allDay: boolean, travel: number | undefined, offsets: readonly number[]): Date | null {
  const minutes = cleanTravel(travel);
  if (allDay || minutes === undefined) return null;
  if (offsets.includes(minutes)) return null;
  return new Date(start.getTime() - minutes * 60000);
}

/** The key part that tells a "Leave now" reminder from the item's others: never a number, so never taken for an offset (ReminderStore.earlierKey). */
export function leaveKeySuffix(minutes: number): string {
  return `leave${minutes}`;
}
