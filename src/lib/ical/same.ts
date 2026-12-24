// Daybook: whether two texts of one calendar object say the same. Servers give
// an item back in words of their own (another order, more properties, other
// stamps), so comparing the text would call every item changed.
import ICAL from 'ical.js';
import { readEventData } from './events';
import { parseIcs } from './parse';
import { readTaskData } from './tasks';

/** The dates a series leaves out or adds, in order. */
function listed(comp: ICAL.Component, name: string): string[] {
  return comp
    .getAllProperties(name)
    .flatMap((p) => p.getValues().map(String))
    .sort();
}

/** The answers of the invited, and what Daybook notes in properties of its own. */
function answersAndNotes(comp: ICAL.Component): string[] {
  return [
    ...comp.getAllProperties('attendee').map((p) => `${String(p.getFirstValue()).toLowerCase()} ${String(p.getParameter('partstat') ?? '').toUpperCase()}`),
    ...comp.getAllProperties().flatMap((p) => (p.name.startsWith('x-daybook-') ? [`${p.name} ${p.getValues().map(String).join()}`] : [])),
  ].sort();
}

function said(data: string, everything = false): string {
  const root = parseIcs(data);
  const events = root.getAllSubcomponents('vevent').map((c) => {
    // Who organizes it and how others answered is filled in by the server.
    const { organizer: _organizer, attendees, ...own } = readEventData(c);
    return JSON.stringify([String(c.getFirstPropertyValue('recurrence-id') ?? ''), own, attendees.map((a) => a.email.toLowerCase()).sort(), listed(c, 'exdate'), listed(c, 'rdate'), ...(everything ? answersAndNotes(c) : [])]);
  });
  const tasks = root.getAllSubcomponents('vtodo').map((c) => {
    const { created: _created, modified: _modified, ...own } = readTaskData(c);
    return JSON.stringify([own, listed(c, 'exdate'), ...(everything ? answersAndNotes(c) : [])]);
  });
  return [...events, ...tasks].sort().join('\n');
}

/** True when both say the same, as far as the app reads them. One that cannot be read says something else. */
export function saysTheSame(a: string, b: string): boolean {
  return same(a, b, false);
}

/**
 * True when the server's copy is what was sent, in the server's words: the
 * send arrived. Nothing that the user can change here is left out, an answer
 * to an invitation neither: what counts as arrived is not sent again.
 */
export function isWhatWasSent(sent: string, there: string): boolean {
  return same(sent, there, true);
}

function same(a: string, b: string, everything: boolean): boolean {
  if (a === b) return true;
  try {
    return said(a, everything) === said(b, everything);
  } catch {
    return false;
  }
}
