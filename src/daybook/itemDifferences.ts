// Daybook: what differs between two versions of an item beyond the title, the
// start and the place, which the cards of a change in conflict show themselves
// (OutboxUi.tsx). Two versions whose cards look the same differ in one of these.
import type ICAL from 'ical.js';
import { parseIcs } from '@/lib/ical/parse';

/** What is compared, as it is called on screen; for each the properties that make it up. */
const PARTS: [name: string, ...properties: string[]][] = [
  ['end', 'dtend', 'duration'],
  ['due date', 'due'],
  ['repeat', 'rrule', 'rdate', 'exrule'],
  ['skipped dates', 'exdate'],
  ['notes', 'description'],
  ['guests', 'attendee', 'organizer'],
  ['status', 'status', 'completed', 'percent-complete'],
  ['priority', 'priority'],
  ['link', 'url'],
  ['color', 'color'],
];

const written = (comp: ICAL.Component | undefined, names: string[]) =>
  names
    .flatMap((name) => comp?.getAllProperties(name) ?? [])
    .map((p) => p.toICALString())
    .sort()
    .join('\n');

/** When and how each reminder goes off; apps also keep notes of their own in them (when it was dismissed). */
const reminders = (comp: ICAL.Component | undefined) =>
  (comp?.getAllSubcomponents('valarm') ?? [])
    .map((alarm) => written(alarm, ['trigger', 'action']))
    .sort()
    .join('\n');

/** The names of the parts that differ; none when either text cannot be read. */
export function itemDifferences(a: string, b: string): string[] {
  try {
    const [one, other] = [a, b].map((data) => {
      const root = parseIcs(data);
      const all = [...root.getAllSubcomponents('vevent'), ...root.getAllSubcomponents('vtodo')];
      const main = all.find((c) => !c.hasProperty('recurrence-id')) ?? all[0];
      // Dates of a series changed on their own.
      const changed = all
        .filter((c) => c !== main)
        .map((c) => `${written(c, ['recurrence-id', 'summary', 'dtstart', 'location', ...PARTS.flatMap(([, ...names]) => names)])}\n${reminders(c)}`)
        .sort()
        .join('\n');
      return { main, changed };
    });
    const out = PARTS.filter(([, ...names]) => written(one.main, names) !== written(other.main, names)).map(([name]) => name);
    if (reminders(one.main) !== reminders(other.main)) out.push('reminders');
    if (one.changed !== other.changed) out.push('dates changed on their own');
    return out;
  } catch {
    return [];
  }
}
