// Daybook: persistent notifications. An event's or a task's notification that
// stays until the item is dealt with: it cannot be swiped away for good (it
// comes back), survives a restart, and goes once the task is done, the event
// dismissed, or the item deleted, cancelled, declined or no longer persistent.
//
// X-PATRYKPRO-PERSISTENT:TRUE on the series' master or on the VTODO, kept like
// X-PATRYKPRO-HIDDEN (hidden.ts): the series' choice, never an override's.
// The name is upstream Calendar CE's, so either app reads the other's choice.
import type ICAL from 'ical.js';

export const PERSISTENT_PROPERTY = 'x-patrykpro-persistent';

/** Whether a VEVENT or VTODO asks for a persistent notification: TRUE, in any case. */
export function readPersistent(comp: ICAL.Component): boolean {
  const value = comp.getFirstPropertyValue(PERSISTENT_PROPERTY);
  return value != null && String(value).trim().toUpperCase() === 'TRUE';
}

/** Writes (or, when off, removes) the property. */
export function writePersistent(comp: ICAL.Component, persistent: boolean | undefined) {
  if (persistent) comp.updatePropertyWithValue(PERSISTENT_PROPERTY, 'TRUE');
  else comp.removeAllProperties(PERSISTENT_PROPERTY);
}

/**
 * What names a persistent notification's item between the app, the browser
 * and Android's background refresh: an event by its UID (all of a series'
 * notifications), a task by its UID and due time (a repeating task that
 * moved on to its next date is a new one). As StandingStore.token in Java.
 */
export function standingToken(uid: string, taskDue?: number): string {
  return taskDue === undefined ? uid : `${uid}|${taskDue}`;
}
