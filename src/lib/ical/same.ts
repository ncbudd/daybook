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

function said(data: string): string {
  const root = parseIcs(data);
  const events = root.getAllSubcomponents('vevent').map((c) => {
    // Who organizes it and how others answered is filled in by the server.
    const { organizer: _organizer, attendees, ...own } = readEventData(c);
    return JSON.stringify([String(c.getFirstPropertyValue('recurrence-id') ?? ''), own, attendees.map((a) => a.email.toLowerCase()).sort(), listed(c, 'exdate'), listed(c, 'rdate')]);
  });
  const tasks = root.getAllSubcomponents('vtodo').map((c) => {
    const { created: _created, modified: _modified, ...own } = readTaskData(c);
    return JSON.stringify([own, listed(c, 'exdate')]);
  });
  return [...events, ...tasks].sort().join('\n');
}

/** True when both say the same, as far as the app reads them. One that cannot be read says something else. */
export function saysTheSame(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return said(a) === said(b);
  } catch {
    return false;
  }
}
