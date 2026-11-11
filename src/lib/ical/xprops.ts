// Daybook's own X- properties (X-DAYBOOK-*) and the names they replaced.
//
// Items saved by earlier versions carry the older names (X-PATRYKPRO-*).
// Readers accept both, the new name winning; writers write only the new name
// and remove the old one, so an item that is saved again ends up with the new
// name alone, never both.
import type ICAL from 'ical.js';

/** The names earlier versions wrote, lower case as ical.js keeps them. */
export const LEGACY_HIDDEN = 'x-patrykpro-hidden';
export const LEGACY_SINCE = 'x-patrykpro-since';
export const LEGACY_PERSISTENT = 'x-patrykpro-persistent';
export const LEGACY_TRAVEL = 'x-patrykpro-travel';

/** The property of this name, else the one of its older name. */
export function firstProperty(comp: ICAL.Component, name: string, legacy: string): ICAL.Property | null {
  return comp.getFirstProperty(name) ?? comp.getFirstProperty(legacy);
}

/** Its value: the new name's if the item has one, else the older name's. */
export function firstValue(comp: ICAL.Component, name: string, legacy: string): unknown {
  return comp.hasProperty(name) ? comp.getFirstPropertyValue(name) : comp.getFirstPropertyValue(legacy);
}
