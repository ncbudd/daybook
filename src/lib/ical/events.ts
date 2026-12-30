// Reading, expanding and modifying VEVENTs.
import ICAL from 'ical.js';
import { normalizeItemColor } from '../color';
import { LEGACY_HIDDEN, LEGACY_PERSISTENT, LEGACY_SINCE } from './xprops';
import { HIDDEN_PROPERTY, readHidden, writeHidden } from '../hidden';
import { PERSISTENT_PROPERTY, readPersistent, writePersistent } from '../persistent';
import { readSince, SINCE_PROPERTY, writeSince } from '../milestone';
import { readTravel, writeTravel } from '../travel';
import { cloneRoot, newUid, parseIcs, wrapCalendar, type ParsedObject } from './parse';
import { applyRecurrence, budgetExpansion, budgetRecurrence, EXPANSION_STEPS, floatingTime, keepsRule, readRecurrence, recurToIcal, skipAhead, untilOf } from './recurrence';
import { dateToIcal, nowUtc, setTextProp, setTimeProp, zoneOf } from './time';
import { buildVTimezone, clockSeconds, skippedSeconds } from './timezone';
import type { Attendee, EditScope, EventData, EventStatus, Occurrence, PartStat, RecurrenceRule } from './types';

const MAX_ITERATIONS = 20000;
const DAY_MS = 86400000;

/**
 * Series whose expansion ran out of budget or reached MAX_ITERATIONS, with
 * the start of the last instance found before that. What lies beyond stays
 * unknown rather than costing the same search again on every render.
 */
const exhausted = new WeakMap<ParsedObject, number>();

/**
 * The series of each calendar that ran out of budget, by address: one that is read again at each refresh counts once. A real calendar has none or a few (a rule that
 * never matches); one made to stall the app has thousands, each of which would cost its full budget.
 * After `FULL_BUDGETS` of them the next ones get half as much each time, down to `LEAST_STEPS`.
 */
const cutSeries = new Map<string, Set<string>>();
const FULL_BUDGETS = 10;
const LEAST_STEPS = 500;

function stepsFor(obj: ParsedObject): number {
  const cut = cutSeries.get(obj.calendarId);
  const over = (cut ? cut.size - Number(cut.has(obj.url)) : 0) - FULL_BUDGETS;
  return over < 0 ? EXPANSION_STEPS : Math.max(LEAST_STEPS, EXPANSION_STEPS / 2 ** (over + 1));
}

// -----------------------------------------------------------------------------
// Reading

function textValue(comp: ICAL.Component, name: string): string {
  const v = comp.getFirstPropertyValue(name);
  return v == null ? '' : String(v);
}

/** A moment as the device's clock shows it, counted as if no clock ever changed. */
function onTheClock(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds());
}

/** How long an event or an instance of a series is. */
function lengthIn(comp: ICAL.Component): ICAL.Duration {
  const ev = new ICAL.Event(comp);
  const length = ev.duration;
  // Written from 02:30 to 03:30 in the night the clocks skip 02:30: both are the same moment, but an hour was meant.
  if (comp.hasProperty('dtend') && !ev.endDate.isDate && skippedSeconds(ev.startDate) && zoneOf(ev.startDate) === zoneOf(ev.endDate)) {
    return ICAL.Duration.fromSeconds(Math.max(0, clockSeconds(ev.endDate) - clockSeconds(ev.startDate)));
  }
  return length;
}

/** The end of an instance that starts at `start`. One in the hour the clocks skip starts later on the clock, and so it ends later. */
function endAfter(start: ICAL.Time, length: ICAL.Duration): ICAL.Time {
  const end = start.clone();
  const skipped = skippedSeconds(start);
  if (skipped) end.adjust(0, 0, 0, skipped);
  end.addDuration(length);
  return end;
}

/** When an event ends. */
function endIn(comp: ICAL.Component): ICAL.Time {
  const ev = new ICAL.Event(comp);
  return skippedSeconds(ev.startDate) ? endAfter(ev.startDate, lengthIn(comp)) : ev.endDate;
}

/** A trigger relative to the end of its event or the due time of its task (RELATED=END). */
export function relatedToEnd(trigger: ICAL.Property): boolean {
  return String(trigger.getParameter('related') ?? '').toUpperCase() === 'END';
}

/**
 * Whether the event editor shows an alarm, as `readAlarms` reads it without
 * an end: a trigger relative to the start, or one at a fixed instant. Saving
 * keeps every other one as written (applyAlarms).
 */
function editorShows(alarm: ICAL.Component): boolean {
  try {
    const trigger = alarm.getFirstProperty('trigger');
    const value = trigger?.getFirstValue();
    return value instanceof ICAL.Time || (value instanceof ICAL.Duration && !relatedToEnd(trigger!));
  } catch {
    return false;
  }
}

/**
 * Reminder offsets in minutes before `start`, and those of them that only a
 * trigger at a fixed instant set: such a reminder does not move with a
 * floating start when the device changes time zone. With `wallClock`, a fixed
 * instant counts by the clock on the wall (what the editor shows and writes
 * back), not by the hours in between, which a change of the clocks makes one
 * more or less. A trigger relative to the end counts only given `end` (an
 * instance's reminders); the editor does not show it.
 */
function readAlarms(comp: ICAL.Component, start: ICAL.Time | null, wallClock = false, end?: ICAL.Time): { offsets: number[]; fixed: number[] } {
  const relative = new Set<number>();
  const absolute = new Set<number>();
  for (const alarm of comp.getAllSubcomponents('valarm')) {
    const trigger = alarm.getFirstProperty('trigger');
    if (!trigger) continue;
    // A TRIGGER ical.js cannot read (a malformed duration) is one reminder lost, not the whole event.
    let value: unknown;
    try {
      value = trigger.getFirstValue();
    } catch {
      continue;
    }
    if (value instanceof ICAL.Duration) {
      if (relatedToEnd(trigger)) {
        if (end && start) relative.add(Math.round((start.toJSDate().getTime() - end.toJSDate().getTime()) / 60000 - value.toSeconds() / 60));
        continue;
      }
      relative.add(Math.round(-value.toSeconds() / 60));
    } else if (value instanceof ICAL.Time && start) {
      absolute.add(Math.round((wallClock ? onTheClock(start.toJSDate()) - onTheClock(value.toJSDate()) : start.toJSDate().getTime() - value.toJSDate().getTime()) / 60000));
    }
  }
  return {
    offsets: [...new Set([...relative, ...absolute])].sort((a, b) => a - b),
    fixed: [...absolute].filter((m) => !relative.has(m)).sort((a, b) => a - b),
  };
}

function emailOf(prop: ICAL.Property): string {
  return String(prop.getFirstValue() ?? '').replace(/^mailto:/i, '');
}

const PART_STATS: readonly PartStat[] = ['NEEDS-ACTION', 'ACCEPTED', 'DECLINED', 'TENTATIVE', 'DELEGATED'];

/** A PARTSTAT as the app knows it: parameter values are case-insensitive, and one it does not know (an X- value, a task's) is none. */
function partStatOf(value: unknown): PartStat | undefined {
  const s = String(value ?? '').toUpperCase();
  return PART_STATS.find((p) => p === s);
}

function readAttendee(prop: ICAL.Property): Attendee {
  return {
    email: emailOf(prop),
    name: (prop.getParameter('cn') as string | undefined) ?? undefined,
    status: partStatOf(prop.getParameter('partstat')),
    role: (prop.getParameter('role') as string | undefined) ?? undefined,
  };
}

function readCategories(comp: ICAL.Component): string[] {
  return comp
    .getAllProperties('categories')
    .flatMap((p) => p.getValues().map(String))
    .filter(Boolean);
}

function readStatus(comp: ICAL.Component): EventStatus | undefined {
  const s = textValue(comp, 'status').toUpperCase();
  return s === 'CONFIRMED' || s === 'TENTATIVE' || s === 'CANCELLED' ? s : undefined;
}

/**
 * The user's reply to an invitation: the PARTSTAT of the attendee matching one
 * of their addresses. Undefined when they are not invited or are the organizer.
 */
export function selfStatusOf(comp: ICAL.Component, self?: ReadonlySet<string>): PartStat | undefined {
  if (!self?.size) return undefined;
  const organizer = comp.getFirstProperty('organizer');
  if (organizer && self.has(emailOf(organizer).toLowerCase())) return undefined;
  const me = comp.getAllProperties('attendee').find((p) => self.has(emailOf(p).toLowerCase()));
  if (!me) return undefined;
  return partStatOf(me.getParameter('partstat')) ?? 'NEEDS-ACTION';
}

/** Event data for a component, optionally overriding start/end (occurrences). */
export function readEventData(comp: ICAL.Component, start?: ICAL.Time, end?: ICAL.Time): EventData {
  const ev = new ICAL.Event(comp);
  const s = start ?? ev.startDate;
  const e = end ?? endIn(comp);
  const organizer = comp.getFirstProperty('organizer');
  const colorText = textValue(comp, 'color');
  const color = normalizeItemColor(colorText);
  return {
    uid: textValue(comp, 'uid'),
    title: textValue(comp, 'summary'),
    description: textValue(comp, 'description'),
    location: textValue(comp, 'location'),
    start: s.toJSDate(),
    end: e.toJSDate(),
    allDay: s.isDate,
    timezone: zoneOf(s),
    ...readRecurrence(comp),
    // An all-day event's fixed reminder as the clock on the wall puts it: a week before at
    // midnight stays "1 week before" across a change of the clocks, also once it is edited.
    alarms: readAlarms(comp, s, s.isDate).offsets,
    status: readStatus(comp),
    busy: textValue(comp, 'transp').toUpperCase() !== 'TRANSPARENT',
    color,
    ...(colorText && !color ? { colorAsWritten: colorText } : {}),
    url: textValue(comp, 'url') || undefined,
    organizer: organizer ? readAttendee(organizer) : undefined,
    attendees: comp.getAllProperties('attendee').map(readAttendee),
    categories: readCategories(comp),
    since: readSince(comp),
    hidden: readHidden(comp),
    persistent: readPersistent(comp),
    ...travelOf(comp),
  };
}

/** Daybook: `travel` when the VEVENT has a travel time (src/lib/travel.ts), else nothing (no key, so data without one compares as before). */
function travelOf(comp: ICAL.Component): { travel?: number } {
  const travel = readTravel(comp);
  return travel === undefined ? {} : { travel };
}

function masterOf(root: ICAL.Component): ICAL.Component | undefined {
  return root.getAllSubcomponents('vevent').find((c) => !c.hasProperty('recurrence-id'));
}

function sameRecurrenceId(a: ICAL.Time, b: ICAL.Time): boolean {
  if (a.isDate || b.isDate) return a.year === b.year && a.month === b.month && a.day === b.day;
  return a.toJSDate().getTime() === b.toJSDate().getTime();
}

function exceptionFor(root: ICAL.Component, rid: ICAL.Time): ICAL.Component | undefined {
  return root.getAllSubcomponents('vevent').find((c) => {
    const v = c.getFirstPropertyValue('recurrence-id');
    return v instanceof ICAL.Time && sameRecurrenceId(v, rid);
  });
}

/**
 * The VEVENT an occurrence comes from in an object without its series: someone invited to
 * some dates of a series only gets those dates, several of them in one object.
 */
function orphanFor(root: ICAL.Component, rid: string | undefined): ICAL.Component | undefined {
  const all = root.getAllSubcomponents('vevent');
  return all.find((c) => {
    const v = c.getFirstPropertyValue('recurrence-id');
    return v instanceof ICAL.Time && serializeRid(v) === rid;
  }) ?? all[0];
}

/** Rebuilds a RECURRENCE-ID time in the zone of the master's DTSTART, preserving UTC/cross-zone instants. */
function ridTime(master: ICAL.Component, rid: string): ICAL.Time {
  const t = ICAL.Time.fromString(rid, null);
  const start = master.getFirstPropertyValue('dtstart');
  if (!t.isDate && start instanceof ICAL.Time) {
    if (t.zone === ICAL.Timezone.utcTimezone) {
      const startZone = zoneOf(start);
      if (startZone !== 'UTC' && startZone !== 'floating' && start.zone) return t.convertToZone(start.zone);
    } else {
      t.zone = start.zone;
    }
  }
  return t;
}

function serializeRid(rid: ICAL.Time | undefined, master?: ICAL.Component): string | undefined {
  if (!rid) return undefined;
  if (rid.isDate || rid.zone === ICAL.Timezone.utcTimezone) return rid.toString();
  const ridZone = zoneOf(rid);
  if (ridZone === 'floating') return rid.toString();
  const start = master?.getFirstPropertyValue('dtstart');
  if (start instanceof ICAL.Time && zoneOf(start) === ridZone) return rid.toString();
  // Cross-timezone RECURRENCE-ID: keep the exact instant in UTC so ridTime never misattributes it to the master's zone.
  return rid.convertToZone(ICAL.Timezone.utcTimezone).toString();
}

function toOccurrence(
  obj: ParsedObject,
  comp: ICAL.Component,
  start: ICAL.Time,
  end: ICAL.Time,
  recurrenceId: ICAL.Time | undefined,
  isRecurring: boolean,
  self?: ReadonlySet<string>,
  master?: ICAL.Component,
): Occurrence {
  const s = start.toJSDate();
  let e = end.toJSDate();
  if (e <= s) e = new Date(s.getTime() + (start.isDate ? DAY_MS : 0));
  const rid = serializeRid(recurrenceId, master);
  const alarms = readAlarms(comp, start, false, end);
  const categories = readCategories(comp);
  return {
    key: rid ? `${obj.url}#${rid}` : obj.url,
    objectUrl: obj.url,
    calendarId: obj.calendarId,
    uid: obj.uid,
    title: textValue(comp, 'summary'),
    location: textValue(comp, 'location'),
    description: textValue(comp, 'description'),
    start: s,
    end: e,
    allDay: start.isDate,
    status: readStatus(comp),
    busy: textValue(comp, 'transp').toUpperCase() !== 'TRANSPARENT',
    color: normalizeItemColor(textValue(comp, 'color')),
    recurrenceId: rid,
    isRecurring,
    isException: comp.hasProperty('recurrence-id'),
    alarms: alarms.offsets,
    ...(alarms.fixed.length ? { fixedAlarms: alarms.fixed } : {}),
    floating: zoneOf(start) === 'floating',
    selfStatus: selfStatusOf(comp, self),
    // A series' date and choice: an override (a moved instance) does not carry its own.
    since: readSince(master ?? comp),
    hidden: readHidden(master ?? comp),
    persistent: readPersistent(master ?? comp),
    // Daybook: the instance's own, like its place (an override carries its own copy).
    ...travelOf(comp),
    ...(categories.length ? { categories } : {}),
  };
}

/**
 * RDATE and EXDATE values, and overrides (RECURRENCE-ID), that a series is
 * expanded with at most. Real series list some hundreds at most; ical.js
 * sorts and walks all of them at every expansion.
 */
export const MAX_SERIES_DATES = 5000;
export const MAX_SERIES_OVERRIDES = 2000;

/** The series as it is expanded, per parsed object: its VEVENTs, the master first among them. */
const expanded = new WeakMap<ParsedObject, { master: ICAL.Component; vevents: ICAL.Component[] }>();

/** The moment a listed date (a DATE, DATE-TIME or PERIOD value) or a RECURRENCE-ID stands for; NaN when it is none. */
function momentOf(value: unknown): number {
  const time = value instanceof ICAL.Period ? value.start : value;
  return time instanceof ICAL.Time ? time.toJSDate().getTime() : NaN;
}

/** How far a moment is from `now`; one that is no moment comes last. */
function distance(moment: number, now: number): number {
  return Number.isNaN(moment) ? Infinity : Math.abs(moment - now);
}

/**
 * The series to expand. One that lists more dates or overrides than any real
 * one has (MAX_SERIES_DATES, MAX_SERIES_OVERRIDES) is expanded from a copy
 * that keeps only those nearest to now (`now`, when the object is first
 * expanded): instances far away lose an exception, a listed date or the
 * changes of their override, and every other one is shown as it is. The
 * object itself, which edits write back, is never changed. Counted once per
 * parsed object.
 */
function seriesOf(obj: ParsedObject, master: ICAL.Component, vevents: ICAL.Component[], now = Date.now()): { master: ICAL.Component; vevents: ICAL.Component[] } {
  const known = expanded.get(obj);
  if (known) return known;
  const count = (comp: ICAL.Component) => ['rdate', 'exdate'].reduce((n, name) => n + comp.getAllProperties(name).reduce((m, prop) => m + prop.getValues().length, 0), 0);
  let series = { master, vevents };
  if (count(master) > MAX_SERIES_DATES || vevents.length - 1 > MAX_SERIES_OVERRIDES) {
    const root = cloneRoot(obj);
    const all = root.getAllSubcomponents('vevent');
    const copy = all.find((c) => !c.hasProperty('recurrence-id'))!;
    // Listed dates: the nearest ones stay, in the properties they were in.
    const listed: { prop: ICAL.Property; value: unknown; far: number }[] = [];
    for (const name of ['rdate', 'exdate']) {
      for (const prop of copy.getAllProperties(name)) for (const value of prop.getValues()) listed.push({ prop, value, far: distance(momentOf(value), now) });
    }
    if (listed.length > MAX_SERIES_DATES) {
      const kept = new Set(listed.slice().sort((a, b) => a.far - b.far).slice(0, MAX_SERIES_DATES));
      const values = new Map<ICAL.Property, unknown[]>();
      for (const entry of listed) {
        if (!values.has(entry.prop)) values.set(entry.prop, []);
        if (kept.has(entry)) values.get(entry.prop)!.push(entry.value);
      }
      for (const [prop, left] of values) {
        if (left.length) prop.setValues(left as never[]);
        else copy.removeProperty(prop);
      }
    }
    // Overrides: the nearest ones stay; the others' instances are the series' own again.
    let others = all.filter((c) => c !== copy);
    if (others.length > MAX_SERIES_OVERRIDES) {
      const far = new Map(others.map((c) => [c, distance(momentOf(c.getFirstPropertyValue('recurrence-id')), now)]));
      const kept = new Set(others.slice().sort((a, b) => far.get(a)! - far.get(b)!).slice(0, MAX_SERIES_OVERRIDES));
      for (const c of others) if (!kept.has(c)) root.removeSubcomponent(c);
      others = others.filter((c) => kept.has(c));
    }
    series = { master: copy, vevents: [copy, ...others] };
  }
  expanded.set(obj, series);
  return series;
}

/**
 * The one occurrence of an event that does not repeat, per parsed object and
 * the addresses it was read with: it is the same for every range, and every
 * view, the mini calendar and the reminders ask for ranges over all items.
 */
const singles = new WeakMap<ParsedObject, { self?: ReadonlySet<string>; zone: string; occ: Occurrence }>();

/**
 * The device's time zone, which a time without one (a floating time, an
 * all-day date) is read in: a cached occurrence is only good in the zone it
 * was read in. Asked at most once a second; the answer is not cheap.
 */
let zoneRead = { at: -Infinity, zone: '' };
function deviceZone(): string {
  const now = Date.now();
  if (now - zoneRead.at > 1000) {
    let zone = '';
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    } catch {
      // Then the offset alone tells a change.
    }
    zoneRead = { at: now, zone: `${zone}|${new Date().getTimezoneOffset()}` };
  }
  return zoneRead.zone;
}

/** The same addresses: the views keep one set per account, the reminders make theirs anew each time. */
function sameAddresses(a?: ReadonlySet<string>, b?: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const address of a) if (!b.has(address)) return false;
  return true;
}

/**
 * All occurrences of an event object that overlap [rangeStart, rangeEnd).
 * `self` holds the user's own (lower-case) addresses, used to read their reply.
 */
export function expandEvent(obj: ParsedObject, rangeStart: Date, rangeEnd: Date, self?: ReadonlySet<string>): Occurrence[] {
  const overlaps = (s: Date, e: Date, allDay: boolean) =>
    s < rangeEnd && (e > rangeStart || (s.getTime() === e.getTime() && s >= rangeStart) || (allDay && s >= rangeStart));
  const zone = deviceZone();
  const known = singles.get(obj);
  if (known && known.zone === zone && sameAddresses(known.self, self)) return overlaps(known.occ.start, known.occ.end, known.occ.allDay) ? [known.occ] : [];

  let vevents = obj.root.getAllSubcomponents('vevent');
  let master = vevents.find((c) => !c.hasProperty('recurrence-id'));
  const out: Occurrence[] = [];

  if (!master) {
    // Orphaned overrides (we were invited to single instances only).
    for (const c of vevents) {
      if (!c.getFirstPropertyValue('dtstart')) continue;
      const ev = new ICAL.Event(c);
      const occ = toOccurrence(obj, c, ev.startDate, endIn(c), c.getFirstPropertyValue('recurrence-id') as ICAL.Time, true, self);
      if (overlaps(occ.start, occ.end, occ.allDay)) out.push(occ);
    }
    return out;
  }

  if (!master.getFirstPropertyValue('dtstart')) return out;
  const single = new ICAL.Event(master);
  if (!single.isRecurring()) {
    const occ = toOccurrence(obj, master, single.startDate, endIn(master), undefined, false, self);
    singles.set(obj, { self, zone, occ });
    if (overlaps(occ.start, occ.end, occ.allDay)) out.push(occ);
    return out;
  }
  // Daybook: a series is worked out once for a stretch around the range asked
  // for and kept, so the weeks beside it (a swipe) cost a look-up rather than a
  // walk from the series' first date, which for a long-running one is most of
  // the cost of drawing a week.
  // Several stretches: the view, the reminders and the agenda each ask for their own in turn.
  const kept = (seriesCache.get(obj) ?? []).filter((c) => c.zone === zone && sameAddresses(c.self, self));
  const cached = kept.find((c) => c.from <= rangeStart.getTime() && c.to >= rangeEnd.getTime());
  if (cached) {
    return cached.occs.filter((o) => overlaps(o.start, o.end, o.allDay));
  }
  const from = new Date(rangeStart.getTime() - SERIES_MARGIN_MS);
  const to = new Date(rangeEnd.getTime() + SERIES_MARGIN_MS);
  const occs = seriesOccurrences(obj, master, vevents, from, to, self);
  seriesCache.set(obj, [...kept.slice(1 - MAX_STRETCHES), { self, zone, from: from.getTime(), to: to.getTime(), occs }]);
  return occs.filter((o) => overlaps(o.start, o.end, o.allDay));
}

/** How far before and after the range asked for a series is worked out (and kept). */
export const SERIES_MARGIN_MS = 31 * DAY_MS;
const MAX_STRETCHES = 4;
const seriesCache = new WeakMap<ParsedObject, { self?: ReadonlySet<string>; zone: string; from: number; to: number; occs: Occurrence[] }[]>();

/** The instances of a repeating event between `rangeStart` and `rangeEnd`, overrides included. */
function seriesOccurrences(obj: ParsedObject, master: ICAL.Component, vevents: ICAL.Component[], rangeStart: Date, rangeEnd: Date, self?: ReadonlySet<string>): Occurrence[] {
  const overlaps = (s: Date, e: Date, allDay: boolean) =>
    s < rangeEnd && (e > rangeStart || (s.getTime() === e.getTime() && s >= rangeStart) || (allDay && s >= rangeStart));
  const out: Occurrence[] = [];
  ({ master, vevents } = seriesOf(obj, master, vevents));
  const event = new ICAL.Event(master);

  // The instances found: by the moment of their RECURRENCE-ID, which an
  // override may name in UTC or another TZID while the master has its own, or
  // by the day of one that is a date.
  const seen = new Set<string>();
  const dayOf = (rid: ICAL.Time) => `${rid.year}-${rid.month}-${rid.day}`;
  const idOf = (rid: ICAL.Time) => (rid.isDate ? dayOf(rid) : String(rid.toJSDate().getTime()));
  const exceptionsById = new Map<string, ICAL.Component>();

  for (const c of vevents) {
    if (c !== master && c.getFirstPropertyValue('uid') === master.getFirstPropertyValue('uid')) {
      event.relateException(c);
      const excRid = c.getFirstPropertyValue('recurrence-id');
      if (excRid instanceof ICAL.Time) exceptionsById.set(idOf(excRid), c);
    }
  }

  const length = lengthIn(master);
  const durationMs = Math.max(0, length.toSeconds() * 1000);
  // Extra dates (RDATE) and excluding rules count from the first date; so does a second rule.
  const oneRule = master.getAllProperties('rrule').length === 1 && !master.hasProperty('rdate') && !master.hasProperty('exrule');
  const begin = oneRule ? skipAhead(master.getFirstPropertyValue('rrule'), event.startDate, rangeStart.getTime() - durationMs - DAY_MS) : event.startDate;
  const iterator = begin === event.startDate ? event.iterator() : new ICAL.RecurExpansion({ component: master, dtstart: begin });
  const budget = budgetExpansion(iterator, stepsFor(obj));
  const stop = exhausted.get(obj) ?? Infinity;
  // Nothing is known past `stop`. A range that begins after it would only pay
  // for the walk up to there, which costs as much as it did the first time.
  const reachable = stop + durationMs + DAY_MS >= rangeStart.getTime();
  let last = -Infinity;
  let next: ICAL.Time | null;
  let n = 0;
  while (reachable && last < stop && n++ < MAX_ITERATIONS && (next = iterator.next())) {
    const nextDate = next.toJSDate();
    last = nextDate.getTime();
    if (nextDate >= rangeEnd) break;
    if (nextDate.getTime() + durationMs + DAY_MS < rangeStart.getTime()) continue;
    const details = event.getOccurrenceDetails(next);
    let comp = details.item.component;
    let start = details.startDate;
    let end = comp === master ? endAfter(start, length) : skippedSeconds(start) ? endAfter(start, lengthIn(comp)) : details.endDate;
    let rid = details.recurrenceId;
    if (comp === master) {
      const matched = exceptionsById.get(idOf(next)) ?? (next.isDate ? undefined : exceptionsById.get(dayOf(next)));
      if (matched) {
        comp = matched;
        if (matched.getFirstPropertyValue('dtstart')) {
          const excEv = new ICAL.Event(matched);
          start = excEv.startDate;
          end = endIn(matched);
        }
        const excRid = matched.getFirstPropertyValue('recurrence-id');
        if (excRid instanceof ICAL.Time) rid = excRid;
      }
    }
    const occ = toOccurrence(obj, comp, start, end, rid, true, self, master);
    seen.add(idOf(next));
    if (rid !== next) seen.add(idOf(rid));
    if (occ.status === 'CANCELLED' && occ.isException) continue;
    if (overlaps(occ.start, occ.end, occ.allDay)) out.push(occ);
  }
  // The instances found are real; the series is shown up to there, and not
  // searched past it again. The same goes for one that reached the most
  // instances shown of a series: nothing after them would be shown either.
  if (budget.cut || n > MAX_ITERATIONS) {
    if (budget.cut) cutSeries.set(obj.calendarId, (cutSeries.get(obj.calendarId) ?? new Set()).add(obj.url));
    exhausted.set(obj, last);
  }

  // Overrides moved into the range from an instance outside of it.
  for (const c of vevents) {
    if (c === master) continue;
    const rid = c.getFirstPropertyValue('recurrence-id') as ICAL.Time | null;
    if (!rid || !c.getFirstPropertyValue('dtstart')) continue;
    const ev = new ICAL.Event(c);
    const occ = toOccurrence(obj, c, ev.startDate, endIn(c), rid, true, self, master);
    if (!seen.has(idOf(rid)) && !seen.has(dayOf(rid)) && occ.status !== 'CANCELLED' && overlaps(occ.start, occ.end, occ.allDay)) {
      // Only if the RRULE actually produces this instance (not EXDATE'd).
      out.push(occ);
    }
  }
  return out;
}

/**
 * Event data for editing. For 'all' scope this is the master with the
 * occurrence's own start/end so the form shows what the user clicked.
 */
export function eventDataFor(obj: ParsedObject, occ: Pick<Occurrence, 'recurrenceId' | 'start' | 'end'>): EventData {
  const master = masterOf(obj.root);
  if (occ.recurrenceId && master) {
    const exc = exceptionFor(obj.root, ridTime(master, occ.recurrenceId));
    const base = readEventData(exc ?? master);
    const { rrule, ruleAsWritten } = readRecurrence(master);
    return {
      ...base,
      rrule,
      ruleAsWritten,
      since: readSince(master),
      hidden: readHidden(master),
      persistent: readPersistent(master),
      start: occ.start,
      end: occ.end,
    };
  }
  const comp = master ?? orphanFor(obj.root, occ.recurrenceId)!;
  return readEventData(comp);
}

/** What says when a series and one instance of it are: not the same after a change of its dates or its rule. */
function datesText(root: ICAL.Component, recurrenceId: string): string {
  const master = masterOf(root);
  const exc = master && exceptionFor(root, ridTime(master, recurrenceId));
  const names = ['dtstart', 'dtend', 'duration', 'rrule', 'rdate', 'exdate', 'exrule'];
  return [master, exc].map((c) => (c ? names.map((n) => propertiesText(c, n)).join('\n') : '')).join('\n\n');
}

/**
 * The form's `edited` data for an event that was changed since the form opened
 * (`opened`, with `shown` in it), by a sync or another edit: what the user
 * changed, on the event as it is now. Null when that cannot be told: the dates
 * or the rule of a series changed, so the instance shown may be another one or
 * none.
 */
export function editsOnto(opened: string, obj: ParsedObject, occ: Pick<Occurrence, 'recurrenceId' | 'start' | 'end'>, shown: EventData, edited: EventData): EventData | null {
  if (opened === obj.data) return edited;
  if (occ.recurrenceId && datesText(parseIcs(opened), occ.recurrenceId) !== datesText(obj.root, occ.recurrenceId)) return null;
  return mergeEventEdits(shown, edited, eventDataFor(obj, occ));
}

// -----------------------------------------------------------------------------
// Writing

export type WriteOp =
  | { type: 'create'; calendarId: string; uid: string; data: string }
  | { type: 'update'; url: string; etag: string; data: string }
  | { type: 'delete'; url: string; etag: string };

/** The alarms the editor shows, each with its minutes before the start as `readAlarms` counts them. */
function shownAlarms(comp: ICAL.Component): { alarm: ICAL.Component; minutes: number }[] {
  const start = comp.getFirstPropertyValue('dtstart');
  if (!(start instanceof ICAL.Time)) return [];
  return comp
    .getAllSubcomponents('valarm')
    .filter(editorShows)
    .map((alarm) => {
      const only = new ICAL.Component('vevent');
      only.addSubcomponent(ICAL.Component.fromString(alarm.toString()));
      return { alarm, minutes: readAlarms(only, start, start.isDate).offsets[0] };
    });
}

/**
 * Writes the editor's alarms. One that stays keeps what it is besides its time
 * (an e-mail and who it goes to, a sound); one the editor does not show
 * (relative to the end, say) stays as written. `before`: what was there, read
 * before the event's times changed.
 */
function applyAlarms(comp: ICAL.Component, alarms: number[], title: string, before: { alarm: ICAL.Component; minutes: number }[]) {
  for (const { alarm, minutes } of before) if (!alarms.includes(minutes)) comp.removeSubcomponent(alarm);
  // Those shown whose minutes cannot be told (no start to count from) are replaced.
  for (const a of comp.getAllSubcomponents('valarm')) if (editorShows(a) && !before.some((b) => b.alarm === a)) comp.removeSubcomponent(a);
  for (const minutes of alarms) {
    const kept = before.filter((b) => b.minutes === minutes).map((b) => b.alarm);
    const trigger = () => ICAL.Duration.fromSeconds(-minutes * 60);
    for (const alarm of kept) {
      // Relative from here on, as the editor means it: one at a fixed instant would not follow the event.
      const prop = alarm.getFirstProperty('trigger');
      if (prop && !(prop.getFirstValue() instanceof ICAL.Duration)) {
        alarm.removeAllProperties('trigger');
        alarm.updatePropertyWithValue('trigger', trigger());
      }
      if (textValue(alarm, 'action').toUpperCase() === 'DISPLAY') alarm.updatePropertyWithValue('description', title || 'Reminder');
    }
    if (kept.length) continue;
    const alarm = new ICAL.Component('valarm');
    alarm.updatePropertyWithValue('action', 'DISPLAY');
    alarm.updatePropertyWithValue('description', title || 'Reminder');
    alarm.updatePropertyWithValue('trigger', trigger());
    comp.addSubcomponent(alarm);
  }
}

function applyAttendees(comp: ICAL.Component, data: EventData) {
  const existing = new Map(
    comp.getAllProperties('attendee').map((p) => [emailOf(p).toLowerCase(), p]),
  );
  comp.removeAllProperties('attendee');
  for (const a of data.attendees) {
    const prev = existing.get(a.email.toLowerCase());
    const prop = prev ?? new ICAL.Property('attendee');
    if (!prev) {
      prop.setValue(`mailto:${a.email}`);
      prop.setParameter('partstat', a.status ?? 'NEEDS-ACTION');
      prop.setParameter('role', a.role ?? 'REQ-PARTICIPANT');
      prop.setParameter('rsvp', 'TRUE');
    }
    if (a.name) prop.setParameter('cn', a.name);
    comp.addProperty(prop);
  }
  if (data.attendees.length && !comp.hasProperty('organizer') && data.organizer) {
    const org = new ICAL.Property('organizer');
    org.setValue(`mailto:${data.organizer.email}`);
    if (data.organizer.name) org.setParameter('cn', data.organizer.name);
    comp.addProperty(org);
  }
  if (!data.attendees.length) comp.removeAllProperties('organizer');
}

function touch(comp: ICAL.Component, bumpSequence = true) {
  const now = nowUtc();
  comp.updatePropertyWithValue('dtstamp', now);
  comp.updatePropertyWithValue('last-modified', now);
  if (bumpSequence) {
    const seq = Number(comp.getFirstPropertyValue('sequence') ?? 0);
    comp.updatePropertyWithValue('sequence', seq + 1);
  }
}

/**
 * Copies EventData onto a VEVENT, keeping properties we do not model. `first`:
 * the first instance of a series and how long its instances are. When it is in
 * the hour the clocks skip, that is written instead of the times in `data`: a
 * night at 02:30 starts at 03:30 that once, and at 02:30 all the others.
 * `from`: the date of the series that `data` changes, when not its first.
 */
export function applyEventData(comp: ICAL.Component, data: EventData, opts: { rrule: boolean; first?: { start: ICAL.Time; length: ICAL.Duration }; from?: ICAL.Time }) {
  setTextProp(comp, 'summary', data.title.trim());
  setTextProp(comp, 'description', data.description);
  setTextProp(comp, 'location', data.location);
  setTextProp(comp, 'url', data.url);
  // A COLOR the app cannot show stays as written until the user picks a colour or the calendar's.
  const color = data.color ?? data.colorAsWritten;
  if (color === undefined || textValue(comp, 'color') !== color) setTextProp(comp, 'color', color);
  setTextProp(comp, 'status', data.status);
  comp.updatePropertyWithValue('transp', data.busy ? 'OPAQUE' : 'TRANSPARENT');

  const tz = data.allDay ? 'floating' : data.timezone;
  // Read before the times change.
  const alarms = shownAlarms(comp);
  const was = comp.getFirstPropertyValue('dtstart');
  const first = opts.first && !data.allDay && zoneOf(opts.first.start) === tz && skippedSeconds(opts.first.start) ? opts.first : undefined;
  setTimeProp(comp, 'dtstart', first?.start.clone() ?? dateToIcal(data.start, tz, data.allDay, was));
  comp.removeAllProperties('duration');
  let end = data.end;
  if (data.allDay && end <= data.start) end = new Date(data.start.getFullYear(), data.start.getMonth(), data.start.getDate() + 1);
  if (first) {
    const until = first.start.clone();
    until.addDuration(first.length);
    setTimeProp(comp, 'dtend', until);
  } else setTimeProp(comp, 'dtend', dateToIcal(end, tz, data.allDay, was));

  // An unchanged rule, or one the editor could only show, stays as written.
  if (opts.rrule) applyRecurrence(comp, data, data.allDay, !data.allDay && data.timezone === 'floating', was instanceof ICAL.Time ? was : undefined, opts.from);

  comp.removeAllProperties('categories');
  if (data.categories.length) {
    const prop = new ICAL.Property('categories');
    prop.setValues(data.categories);
    comp.addProperty(prop);
  }
  applyAlarms(comp, data.alarms, data.title, alarms);
  applyAttendees(comp, data);
  // A series' master carries them; updateEvent leaves them off an override of one (see `since`).
  writeSince(comp, data.since);
  writeHidden(comp, data.hidden);
  writePersistent(comp, data.persistent);
  // Daybook: travel time, each VEVENT's own like the location (src/lib/travel.ts).
  writeTravel(comp, data.travel);
  touch(comp);
}

/** Adds VTIMEZONE definitions for every TZID referenced but not defined. */
export function addMissingTimezones(root: ICAL.Component) {
  const defined = new Set(root.getAllSubcomponents('vtimezone').map((c) => String(c.getFirstPropertyValue('tzid'))));
  const used = new Set<string>();
  const walk = (c: ICAL.Component) => {
    for (const p of c.getAllProperties()) {
      const tzid = p.getParameter('tzid');
      if (typeof tzid === 'string') used.add(tzid);
    }
    c.getAllSubcomponents().forEach(walk);
  };
  root.getAllSubcomponents().forEach(walk);
  for (const tzid of used) {
    if (defined.has(tzid)) continue;
    const block = buildVTimezone(tzid);
    if (!block) continue;
    const vtz = new ICAL.Component(ICAL.parse(block));
    // Timezones go first by convention.
    const others = [...root.getAllSubcomponents()];
    others.forEach((o) => root.removeSubcomponent(o));
    root.addSubcomponent(vtz);
    others.forEach((o) => root.addSubcomponent(o));
  }
}

function serialize(root: ICAL.Component): string {
  addMissingTimezones(root);
  return root.toString() + '\r\n';
}

/**
 * `recurrence` holds the RRULE, RDATE, EXDATE and EXRULE properties of a
 * series this event continues. They are then what `data` keeps or replaces,
 * as for an edit of a series (see applyRecurrence).
 */
export function createEventIcs(data: EventData, recurrence: ICAL.Property[] = []): string {
  const vevent = new ICAL.Component('vevent');
  vevent.updatePropertyWithValue('uid', data.uid || newUid());
  vevent.updatePropertyWithValue('created', nowUtc());
  for (const prop of recurrence) vevent.addProperty(prop);
  applyEventData(vevent, data, { rrule: true });
  vevent.updatePropertyWithValue('sequence', 0);
  return serialize(wrapCalendar(vevent));
}

function sameSince(a: Date | undefined, b: Date | undefined): boolean {
  return a?.getTime() === b?.getTime();
}

function untilBefore(occStart: ICAL.Time): Date {
  const d = occStart.toJSDate();
  return occStart.isDate ? new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1) : new Date(d.getTime() - 1000);
}

/** The override for one instance of a series, created from the master when missing. */
function ensureException(root: ICAL.Component, master: ICAL.Component, rid: ICAL.Time): ICAL.Component {
  let exc = exceptionFor(root, rid);
  if (!exc) {
    exc = ICAL.Component.fromString(master.toString());
    exc.removeAllProperties('rrule');
    exc.removeAllProperties('rdate');
    exc.removeAllProperties('exdate');
    setTimeProp(exc, 'recurrence-id', rid);
    // The copy still carries the master's dates: move it onto this instance.
    const duration = lengthIn(master);
    setTimeProp(exc, 'dtstart', rid.clone());
    if (exc.hasProperty('dtend')) {
      const end = rid.clone();
      end.addDuration(duration);
      setTimeProp(exc, 'dtend', end);
    }
    root.addSubcomponent(exc);
  }
  return exc;
}

/** A copy of a property as written (its jCal, plain JSON), with `values` instead of its own when given. */
function copyProperty(prop: ICAL.Property, values?: unknown[]): ICAL.Property {
  const jcal = JSON.parse(JSON.stringify(prop.toJSON())) as unknown[];
  return new ICAL.Property((values ? [...jcal.slice(0, 3), ...values] : jcal) as never);
}

/** Whether the last instance of a rule comes before `rid`, by its own UNTIL or COUNT. */
function endsBefore(recur: ICAL.Recur, master: ICAL.Component, rid: ICAL.Time): boolean {
  if (recur.until) return untilOf(recur, rid)!.compare(rid) < 0;
  const start = master.getFirstPropertyValue('dtstart');
  if (!recur.count || !(start instanceof ICAL.Time)) return false;
  const iter = recur.iterator(start);
  const budget = budgetRecurrence([iter]);
  const cut = rid.toJSDate().getTime();
  for (let next = iter.next(); next; next = iter.next()) if (next.toJSDate().getTime() >= cut) return false;
  return !budget.cut;
}

/**
 * Ends the series before `rid`: every RRULE gets an UNTIL, and the dates of
 * RDATE and EXDATE from `rid` on leave the master, as do the overrides of
 * instances from `rid` on. Those are returned (the overrides as copies), for
 * a series that continues from there.
 */
function endSeriesBefore(root: ICAL.Component, master: ICAL.Component, rid: ICAL.Time): { listed: ICAL.Property[]; overrides: ICAL.Component[] } {
  for (const prop of master.getAllProperties('rrule')) {
    const recur = prop.getFirstValue();
    if (!(recur instanceof ICAL.Recur)) continue;
    // One that ended before (the instance is a date of an RDATE, or of another rule) stays as it is: an UNTIL at `rid` would make it go on.
    if (endsBefore(recur, master, rid)) continue;
    // The rule as written, cut short: going through the editor's model of it would drop what that cannot express.
    const ended = recur.clone();
    const u = untilBefore(rid);
    ended.count = null;
    ended.until = rid.isDate
      ? ICAL.Time.fromData({ year: u.getFullYear(), month: u.getMonth() + 1, day: u.getDate(), isDate: true })
      : zoneOf(rid) === 'floating'
        ? floatingTime(u)
        : ICAL.Time.fromJSDate(u, true);
    prop.setValue(ended);
  }
  const cut = rid.toJSDate().getTime();
  const later: ICAL.Property[] = [];
  for (const prop of [...master.getAllProperties('rdate'), ...master.getAllProperties('exdate')]) {
    // Values as written (jCal), side by side with when each one is.
    const raw = (prop.toJSON() as unknown[]).slice(3);
    const at = prop.getValues().map((v) => (v instanceof ICAL.Period ? v.start : (v as ICAL.Time)).toJSDate().getTime());
    const after = raw.filter((_, i) => at[i] >= cut);
    if (!after.length) continue;
    later.push(copyProperty(prop, after));
    const before = raw.filter((_, i) => at[i] < cut);
    master.removeProperty(prop);
    if (before.length) master.addProperty(copyProperty(prop, before));
  }
  const overrides: ICAL.Component[] = [];
  for (const c of root.getAllSubcomponents('vevent')) {
    const r = c.getFirstPropertyValue('recurrence-id');
    if (r instanceof ICAL.Time && r.toJSDate().getTime() >= cut) {
      overrides.push(ICAL.Component.fromString(c.toString()));
      root.removeSubcomponent(c);
    }
  }
  touch(master);
  return { listed: later, overrides };
}

/**
 * Copies of the master's RRULEs for a series that goes on from `rid`. A rule
 * with a COUNT keeps only the instances it has from `rid` on (those before
 * stay with the old series), and one with none left is not copied.
 */
function rulesFrom(master: ICAL.Component, rid: ICAL.Time): ICAL.Property[] {
  const dtstart = master.getFirstPropertyValue('dtstart');
  const cut = rid.toJSDate().getTime();
  const out: ICAL.Property[] = [];
  for (const prop of master.getAllProperties('rrule')) {
    const recur = prop.getFirstValue();
    if (!(recur instanceof ICAL.Recur) || !recur.count || !(dtstart instanceof ICAL.Time)) {
      out.push(copyProperty(prop));
      continue;
    }
    // Counted the way the series counts them: from DTSTART, EXDATEs included.
    const iter = recur.iterator(dtstart);
    budgetRecurrence([iter]);
    let before = 0;
    for (let next = iter.next(); next && next.toJSDate().getTime() < cut; next = iter.next()) before++;
    if (before >= recur.count) continue;
    const rest = recur.clone();
    rest.count = recur.count - before;
    const copy = copyProperty(prop);
    copy.setValue(rest);
    out.push(copy);
  }
  return out;
}

/** Where an instance of a series lands once the series has moved (see seriesMover). */
type Mover = (time: ICAL.Time) => ICAL.Time;

const WEEK_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const dayNumber = (t: ICAL.Time) => Math.round(Date.UTC(t.year, t.month - 1, t.day) / DAY_MS);
const clockOf = (t: ICAL.Time) => (t.isDate ? 0 : t.hour * 3600 + t.minute * 60 + t.second);
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * `time` on the wall clock of the series that starts at `start`: read in the
 * series' zone. A floating time or a date stays as written; on a floating or
 * all-day series a time with a zone is read on the device's clock, as the
 * series' instances are.
 */
function onSeriesClock(time: ICAL.Time, start: ICAL.Time): ICAL.Time {
  if (time.isDate) return time;
  const zone = zoneOf(start);
  const own = zoneOf(time);
  if (own === 'floating' || own === zone) return time;
  if (zone === 'floating') {
    const d = time.toJSDate();
    return ICAL.Time.fromData({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds(), isDate: false });
  }
  return time.convertToZone(start.zone!);
}

/** The day of month `month` a monthly rule falls on, undefined when the rule names none there or is not one the editor writes. */
function monthlyRuleDay(rule: unknown, start: ICAL.Time, year: number, month: number): number | undefined {
  if (!(rule instanceof ICAL.Recur) || rule.freq !== 'MONTHLY') return undefined;
  const parts = rule.parts as Record<string, (string | number)[] | undefined>;
  const others = Object.entries(parts).filter(([name, v]) => v?.length && name !== 'BYDAY' && name !== 'BYMONTHDAY');
  if (others.length) return undefined;
  const monthDays = (parts.BYMONTHDAY ?? []).map(Number);
  const days = (parts.BYDAY ?? []).map(String);
  const length = daysIn(year, month);
  let day: number | undefined;
  if (!monthDays.length && !days.length) day = start.day;
  else if (monthDays.length === 1 && !days.length) day = monthDays[0] > 0 ? monthDays[0] : length + 1 + monthDays[0];
  else if (days.length === 1 && !monthDays.length) {
    const m = /^([+-]?[1-5])(SU|MO|TU|WE|TH|FR|SA)$/.exec(days[0]);
    if (!m) return undefined;
    const n = Number(m[1]);
    const weekday = WEEK_CODES.indexOf(m[2]);
    if (n > 0) day = 1 + ((weekday - new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 7) % 7) + (n - 1) * 7;
    else day = length - ((new Date(Date.UTC(year, month - 1, length)).getUTCDay() - weekday + 7) % 7) + (n + 1) * 7;
  }
  return day && day >= 1 && day <= length ? day : undefined;
}

/**
 * How the instances of a series move when the instance at `from` moves to
 * `to` (the new DTSTART, as written, with `rule` its new RRULE): by as many
 * days on the calendar and as much time on the clock of the series, which
 * keeps every instance at its wall-clock time across changes of the clocks.
 * A monthly rule moves by months instead, onto the day the rule names in each
 * of them (the 2nd Tuesday, the 6th). The value comes out like `to`: a date,
 * or a time in its zone. Undefined when nothing moved.
 */
function seriesMover(from: ICAL.Time, to: ICAL.Time, rule?: unknown): Mover | undefined {
  const days = dayNumber(to) - dayNumber(from);
  const seconds = clockOf(to) - clockOf(from);
  if (!days && !seconds && from.isDate === to.isDate && zoneOf(from) === zoneOf(to)) return undefined;
  const months = to.year * 12 + to.month - (from.year * 12 + from.month);
  return (time) => {
    const w = onSeriesClock(time, from);
    const t = ICAL.Time.fromData({ year: w.year, month: w.month, day: w.day, hour: 0, minute: 0, second: 0, isDate: false });
    let projected = false;
    if (days) {
      const index = w.year * 12 + w.month - 1 + months;
      const year = Math.floor(index / 12);
      const month = (index % 12) + 1;
      const day = monthlyRuleDay(rule, to, year, month);
      if (day) {
        t.year = year;
        t.month = month;
        t.day = day;
        projected = true;
      }
    }
    t.adjust(projected ? 0 : days, 0, 0, clockOf(w) + seconds);
    if (to.isDate) return ICAL.Time.fromData({ year: t.year, month: t.month, day: t.day, isDate: true });
    return ICAL.Time.fromData({ year: t.year, month: t.month, day: t.day, hour: t.hour, minute: t.minute, second: t.second, isDate: false }, to.zone);
  };
}

/** Sets the values of a date property (EXDATE, RDATE), all of one kind, with the TZID and VALUE they need. */
function setTimeValues(prop: ICAL.Property, values: (ICAL.Time | ICAL.Period)[]) {
  const first = values[0];
  const time = first instanceof ICAL.Period ? first.start : first;
  const tzid = time.isDate ? undefined : time.zone?.tzid;
  if (!tzid || tzid === 'UTC' || tzid === 'floating') prop.removeParameter('tzid');
  else prop.setParameter('tzid', tzid);
  prop.resetType(first instanceof ICAL.Period ? 'period' : time.isDate ? 'date' : 'date-time');
  if (prop.isMultiValue) prop.setValues(values);
  else prop.setValue(values[0]);
}

/** Moves every value of the EXDATE and RDATE properties of `comp`, each property keeping its values together and its other parameters. */
function moveListed(comp: ICAL.Component, move: Mover) {
  for (const name of ['exdate', 'rdate']) {
    for (const prop of comp.getAllProperties(name)) {
      const values = prop.getValues().filter((v): v is ICAL.Time | ICAL.Period => v instanceof ICAL.Time || v instanceof ICAL.Period);
      if (!values.length) continue;
      const moved = values.map((v) => {
        if (!(v instanceof ICAL.Period)) return move(v);
        const start = move(v.start);
        // A period of a series that became all-day is the day it starts on.
        if (start.isDate) return start;
        const period = v.clone();
        period.start = start;
        if (period.end) period.end = move(v.end!);
        return period;
      });
      // A period among dates (once the series is all-day) is one of them.
      const kinds = new Set(moved.map((v) => (v instanceof ICAL.Period ? 'period' : v.isDate ? 'date' : 'date-time')));
      setTimeValues(prop, kinds.size > 1 ? moved.map((v) => (v instanceof ICAL.Period ? v.start : v)) : moved);
    }
  }
}

/** Properties that belong to one VEVENT of a series and never pass from the master to an override. */
const OWN_PROPERTIES = new Set([
  'uid', 'dtstart', 'dtend', 'duration', 'recurrence-id', 'rrule', 'rdate', 'exdate', 'exrule',
  'dtstamp', 'last-modified', 'sequence', 'created', SINCE_PROPERTY, HIDDEN_PROPERTY, PERSISTENT_PROPERTY,
  // The names earlier versions wrote stay listed: items not saved since still carry them.
  LEGACY_SINCE, LEGACY_HIDDEN, LEGACY_PERSISTENT,
]);

/** The properties of one name as text, in an order of their own: for telling whether two VEVENTs have the same. */
function propertiesText(comp: ICAL.Component, name: string): string {
  return comp.getAllProperties(name).map((p) => p.toICALString()).sort().join('\n');
}

/** The reminders as text, without the DESCRIPTION each carries (the title of its own VEVENT). */
function alarmsText(comp: ICAL.Component): string {
  return comp
    .getAllSubcomponents('valarm')
    .map((a) => {
      const copy = ICAL.Component.fromString(a.toString());
      copy.removeAllProperties('description');
      return copy.toString();
    })
    .sort()
    .join('\n');
}

/** What a master says before an edit of the series, for bringing the edit to its overrides (followSeries). */
interface SeriesSnapshot {
  props: Map<string, string>;
  alarms: string;
  /** The length of an instance. */
  seconds: number;
}

function snapshotSeries(master: ICAL.Component): SeriesSnapshot {
  const props = new Map<string, string>();
  for (const p of master.getAllProperties()) if (!OWN_PROPERTIES.has(p.name) && !props.has(p.name)) props.set(p.name, propertiesText(master, p.name));
  return { props, alarms: alarmsText(master), seconds: lengthIn(master).toSeconds() };
}

/**
 * Brings an edit of a whole series (from `before` to `master` as it is now)
 * to one of its overrides, three ways: what the edit changed on the master
 * changes on the override wherever the override still has what the master
 * had (a property, its reminders, its time), and what the override changed
 * itself stays. With `move`, the series moved: the override's RECURRENCE-ID
 * follows its instance, and so does its start when the instance was never
 * moved on its own. True when anything changed.
 */
function followSeries(o: ICAL.Component, before: SeriesSnapshot, master: ICAL.Component, move?: Mover): boolean {
  let changed = false;
  const names = new Set([...before.props.keys(), ...master.getAllProperties().map((p) => p.name)].filter((n) => !OWN_PROPERTIES.has(n)));
  for (const name of names) {
    const was = before.props.get(name) ?? '';
    const now = propertiesText(master, name);
    if (was === now || propertiesText(o, name) !== was) continue;
    o.removeAllProperties(name);
    for (const p of master.getAllProperties(name)) o.addProperty(copyProperty(p));
    changed = true;
  }
  const alarms = alarmsText(master);
  if (alarms !== before.alarms && alarmsText(o) === before.alarms) {
    for (const a of o.getAllSubcomponents('valarm')) o.removeSubcomponent(a);
    const title = textValue(o, 'summary');
    for (const a of master.getAllSubcomponents('valarm')) {
      const copy = ICAL.Component.fromString(a.toString());
      if (copy.hasProperty('description')) copy.updatePropertyWithValue('description', title || 'Reminder');
      o.addSubcomponent(copy);
    }
    changed = true;
  }
  const rid = o.getFirstPropertyValue('recurrence-id');
  if (move && rid instanceof ICAL.Time) {
    const start = o.getFirstPropertyValue('dtstart');
    const unmoved =
      start instanceof ICAL.Time && start.isDate === rid.isDate && sameRecurrenceId(start, rid) && lengthIn(o).toSeconds() === before.seconds;
    const moved = move(rid);
    setTimeProp(o, 'recurrence-id', moved);
    if (unmoved) {
      const duration = lengthIn(master);
      setTimeProp(o, 'dtstart', moved.clone());
      if (o.hasProperty('dtend')) {
        const end = moved.clone();
        end.addDuration(duration);
        setTimeProp(o, 'dtend', end);
      } else if (o.hasProperty('duration')) o.updatePropertyWithValue('duration', duration);
    }
    changed = true;
  }
  return changed;
}

/**
 * The RECURRENCE-IDs among `rids` that the series in `root` has an instance at. One past
 * where its expansion ran out of budget counts as one, as nothing says it is not.
 */
function instancesOf(root: ICAL.Component, rids: ICAL.Time[]): Set<ICAL.Time> {
  const found = new Set<ICAL.Time>();
  if (!rids.length) return found;
  try {
    // Expanded as written, as every reader of the object will: a rule built in
    // memory is not always walked by ical.js as the same rule read back.
    const copy = masterOf(parseIcs(root.toString() + '\r\n'))!;
    return instancesIn(copy, rids, found);
  } catch {
    // Nothing tells which are gone: all stay.
    return new Set(rids);
  }
}

function instancesIn(series: ICAL.Component, rids: ICAL.Time[], found: Set<ICAL.Time>): Set<ICAL.Time> {
  const last = Math.max(...rids.map((r) => r.toJSDate().getTime()));
  const event = new ICAL.Event(series);
  const iterator = event.iterator();
  const budget = budgetExpansion(iterator);
  const left = new Set(rids);
  let n = 0;
  let next: ICAL.Time | null;
  let ended = false;
  while (left.size && (next = iterator.next())) {
    if (++n > MAX_ITERATIONS) break;
    for (const r of left) {
      if (sameRecurrenceId(r, next)) {
        found.add(r);
        left.delete(r);
      }
    }
    if (next.toJSDate().getTime() > last + DAY_MS) {
      ended = true;
      break;
    }
  }
  if (!ended && (budget.cut || n > MAX_ITERATIONS)) for (const r of left) found.add(r);
  return found;
}

/** Fields that say one thing together: changing one of them changes all. */
const EVENT_UNITS: (keyof EventData)[][] = [
  ['rrule', 'ruleAsWritten'],
  ['color', 'colorAsWritten'],
  ['start', 'end', 'allDay', 'timezone'],
];

/**
 * What the user changed, from `shown` (what the form opened with) to `edited`,
 * made on `onto` instead: every field left as it was shown is that of `onto`.
 */
export function mergeEdits<T extends object>(shown: T, edited: T, onto: T, units: (keyof T)[][]): T {
  const text = (v: unknown) => JSON.stringify(v) ?? '';
  const same = (k: keyof T) => text(shown[k]) === text(edited[k]);
  const out = { ...onto };
  for (const key of new Set([...Object.keys(shown), ...Object.keys(edited)]) as Set<keyof T>) {
    if ((units.find((u) => u.includes(key)) ?? [key]).every(same)) continue;
    if (key in edited) out[key] = edited[key];
    else delete out[key];
  }
  return out;
}

export const mergeEventEdits = (shown: EventData, edited: EventData, onto: EventData) => mergeEdits(shown, edited, onto, EVENT_UNITS);

/** The length of an event on the clock (22:00 to 06:00 is eight hours, also in the night the clocks change). */
function lengthOf(data: Pick<EventData, 'start' | 'end' | 'allDay' | 'timezone'>, own?: unknown): ICAL.Duration {
  const tz = data.allDay ? 'floating' : data.timezone;
  const length = dateToIcal(data.end, tz, data.allDay, own).subtractDate(dateToIcal(data.start, tz, data.allDay, own));
  const real = data.end.getTime() - data.start.getTime();
  // Within the hour the clocks go back over, the clock says it ends before it starts.
  return length.toSeconds() < 0 && real > 0 ? ICAL.Duration.fromSeconds(Math.round(real / 1000)) : length;
}

/**
 * The length the instances of a series get from an edit made on the one at
 * `rid`: the series' own when the form left it as that instance has it (an
 * hour may be more or less there, in the night the clocks change), else the
 * new one on the clock.
 */
function seriesLength(master: ICAL.Component, rid: ICAL.Time, data: EventData, own: ICAL.Time): ICAL.Duration {
  const length = lengthIn(master);
  if (data.allDay === own.isDate) {
    const end = endAfter(rid, length);
    if (end.toJSDate().getTime() - rid.toJSDate().getTime() === data.end.getTime() - data.start.getTime()) return length;
  }
  return lengthOf(data, own);
}

/**
 * The end to write for a series that starts at `start` with instances of
 * `length`. DTSTART to DTEND counts as real time for all of them, so a first
 * one in the night the clocks change must not lend them its odd hour.
 */
function seriesEnd(start: Date, length: ICAL.Duration, allDay: boolean): Date {
  return allDay ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + Math.round(length.toSeconds() / 86_400)) : new Date(start.getTime() + length.toSeconds() * 1000);
}

/**
 * An edit of the series made in the form of an instance that was changed on
 * its own (`exc`): the form showed that instance's title, times and all, and
 * only what the user changed there is meant for the series. Everything else
 * stays the series' own; a new time moves the series by as much as it moved
 * the instance. Returned as if made on the instance the series itself has there.
 */
function onSeriesOwn(master: ICAL.Component, exc: ICAL.Component, rid: ICAL.Time, start: Date, data: EventData): { data: EventData; start: Date } {
  const own = readEventData(master);
  const length = lengthIn(master);
  const endOf = (t: ICAL.Time, by = length) => endAfter(t, by).toJSDate();
  const base: EventData = { ...own, start: rid.toJSDate(), end: endOf(rid) };
  // As eventDataFor shows it: what belongs to the series is the series'.
  const { rrule, ruleAsWritten, since, hidden, persistent } = own;
  const its = readEventData(exc);
  const shown: EventData = { ...its, start, end: new Date(start.getTime() + (its.end.getTime() - its.start.getTime())), rrule, ruleAsWritten, since, hidden, persistent };
  const merged = mergeEventEdits(shown, data, base);
  const moved = shown.start.getTime() !== data.start.getTime() || shown.end.getTime() !== data.end.getTime();
  if (shown.allDay !== data.allDay) {
    // Made all-day, or given a time: as set there, on the series' own day, or as many days from it as the day was moved.
    const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
    const at = new Date(base.start.getFullYear(), base.start.getMonth(), base.start.getDate() + day(data.start) - day(shown.start), data.start.getHours(), data.start.getMinutes());
    const end = data.allDay ? new Date(at.getFullYear(), at.getMonth(), at.getDate() + day(data.end) - day(data.start)) : new Date(at.getTime() + data.end.getTime() - data.start.getTime());
    return { data: { ...merged, start: at, end }, start: base.start };
  }
  // Another zone alone is the same moment, written in that zone.
  const timezone = shown.timezone === data.timezone ? own.timezone : data.timezone;
  if (!moved) return { data: { ...merged, start: base.start, end: base.end, allDay: base.allDay, timezone }, start: base.start };
  // The same step on the calendar and the clock, from where the series has it.
  const excStart = exc.getFirstPropertyValue('dtstart');
  const tz = shown.allDay ? 'floating' : shown.timezone;
  const from = dateToIcal(shown.start, tz, shown.allDay, excStart);
  const to = dateToIcal(data.start, tz, shown.allDay, excStart);
  const at = rid.clone();
  at.adjust(dayNumber(to) - dayNumber(from), 0, 0, rid.isDate ? 0 : clockOf(to) - clockOf(from));
  const was = lengthOf(shown, excStart).toSeconds();
  const now = lengthOf({ ...data, timezone: shown.timezone }, excStart).toSeconds();
  // A new length is meant for all of them; an unchanged one was the instance's own.
  const by = was === now || rid.isDate !== data.allDay ? length : ICAL.Duration.fromSeconds(now);
  return { data: { ...merged, start: at.toJSDate(), end: endOf(at, by), allDay: rid.isDate, timezone }, start: base.start };
}

export function updateEvent(
  obj: ParsedObject,
  occ: Pick<Occurrence, 'recurrenceId' | 'start'>,
  data: EventData,
  scope: EditScope,
): WriteOp[] {
  const root = cloneRoot(obj);
  const master = masterOf(root);

  if (!occ.recurrenceId || !master) {
    const comp = master ?? orphanFor(root, occ.recurrenceId)!;
    applyEventData(comp, data, { rrule: !comp.hasProperty('recurrence-id') });
    return [{ type: 'update', url: obj.url, etag: obj.etag, data: serialize(root) }];
  }

  const rid = ridTime(master, occ.recurrenceId);
  const masterStart = master.getFirstPropertyValue('dtstart') as ICAL.Time;

  if (scope === 'future' && sameRecurrenceId(rid, masterStart)) scope = 'all';

  if (scope === 'single') {
    // The override drops the copies of the master's date and choice ensureException made.
    applyEventData(ensureException(root, master, rid), { ...data, rrule: undefined, since: undefined, hidden: undefined, persistent: undefined }, { rrule: false });
    // The date counted from and hiding are the series': changed on one instance, they change on all.
    const sinceChanged = !sameSince(readSince(master), data.since);
    const hiddenChanged = readHidden(master) !== !!data.hidden;
    if (sinceChanged) writeSince(master, data.since);
    if (hiddenChanged) writeHidden(master, data.hidden);
    const persistentChanged = readPersistent(master) !== !!data.persistent;
    if (persistentChanged) writePersistent(master, data.persistent);
    if (sinceChanged || hiddenChanged || persistentChanged) touch(master, false);
    return [{ type: 'update', url: obj.url, etag: obj.etag, data: serialize(root) }];
  }

  // The instance has its own version: the series takes only what was changed, the instance all of it.
  const exc = exceptionFor(root, rid);
  const typed = data;
  if (exc) {
    const own = onSeriesOwn(master, exc, rid, occ.start, data);
    data = own.data;
    occ = { ...occ, start: own.start };
  }
  /** Brings the edit to that version, once its RECURRENCE-ID has followed the series. */
  const applyToException = (c: ICAL.Component) =>
    applyEventData(c, { ...typed, uid: data.uid, rrule: undefined, ruleAsWritten: undefined, since: undefined, hidden: undefined, persistent: undefined }, { rrule: false });

  if (scope === 'all') {
    // Shift the series by however much the clicked instance moved: by days on
    // the calendar and time on the clock, which an instance on the other side
    // of a change of the clocks than the first one keeps as it is.
    // Counted on the clock of the series (its zone), as its instances are.
    // So is its length: a night the clocks change in has an hour more or less than the others.
    const length = seriesLength(master, rid, data, masterStart);
    const zone = data.allDay ? 'floating' : data.timezone;
    // An instance in the hour the clocks skip is shown later than the series has it: it moved from where the series has it, if at all.
    const own = skippedSeconds(rid) && occ.start.getTime() === rid.toJSDate().getTime() ? rid : undefined;
    const from = own ?? dateToIcal(occ.start, zoneOf(masterStart), masterStart.isDate, masterStart);
    const to = own && zone === zoneOf(own) && data.start.getTime() === occ.start.getTime() ? own : dateToIcal(data.start, zone, data.allDay, masterStart);
    const rule = data.rrule ? recurToIcal(data.rrule, data.allDay) : master.getFirstPropertyValue('rrule');
    const shift = seriesMover(from, to, rule);
    const newStart = (shift ? shift(masterStart) : masterStart).clone();
    const before = snapshotSeries(master);
    const was = masterStart.clone();
    const first = newStart.toJSDate();
    applyEventData(master, { ...data, start: first, end: seriesEnd(first, length, data.allDay) }, { rrule: true, first: { start: newStart, length } });
    // Excluded and added dates, and the overrides' instances, move with the
    // series; the overrides take on what the edit changed and they did not.
    const move = seriesMover(was, master.getFirstPropertyValue('dtstart') as ICAL.Time, master.getFirstPropertyValue('rrule'));
    if (move) moveListed(master, move);
    for (const c of root.getAllSubcomponents('vevent')) {
      if (c !== master && c.hasProperty('recurrence-id') && followSeries(c, before, master, move)) touch(c);
    }
    if (exc) applyToException(exc);
    // No longer a series: its changed instances belong to nothing now. Other apps
    // would show them as events of their own, and a new repeat would bring them back.
    if (!master.hasProperty('rrule') && !master.hasProperty('rdate')) {
      for (const c of root.getAllSubcomponents('vevent')) if (c !== master && c.hasProperty('recurrence-id')) root.removeSubcomponent(c);
    }
    return [{ type: 'update', url: obj.url, etag: obj.etag, data: serialize(root) }];
  }

  // 'future': end the current series and start a new one, which carries on
  // the recurrence as written (with its later dates and overrides) when the
  // user left it as it was. A COUNT goes on with the instances the old series
  // did not use.
  const unchanged = !!data.rrule && keepsRule(master, data.rrule, data.allDay, !data.allDay && data.timezone === 'floating');
  let model: RecurrenceRule | undefined;
  try {
    model = readRecurrence(master).rrule;
  } catch {
    model = undefined;
  }
  // One that goes on as a series; a single event ends when the form says.
  const goesOn = !!(data.rrule || data.ruleAsWritten);
  const length = seriesLength(master, rid, data, masterStart);
  if (goesOn) data = { ...data, end: seriesEnd(data.start, length, data.allDay) };
  // Split where the clocks skip the series' hour: it goes on at its own time, not at the one shown that night.
  const first = goesOn && data.start.getTime() === rid.toJSDate().getTime() ? { start: rid, length } : undefined;
  const counted = rulesFrom(master, rid);
  const rules = [...counted, ...master.getAllProperties('exrule').map((p) => copyProperty(p))];
  const before = snapshotSeries(master);
  // The new series is a copy of the master, which keeps what the app does not show.
  const base = ICAL.Component.fromString(master.toString());
  const { listed: later, overrides } = endSeriesBefore(root, master, rid);
  // The same count as before (also with its days moved by a drag): the instances left of it.
  const sameCount = !!data.rrule && !!model && data.rrule.count === model.count && data.rrule.freq === model.freq && data.rrule.interval === model.interval;
  const carried =
    (unchanged || sameCount) && data.rrule && rules.length === 1
      ? { ...data, rrule: { ...data.rrule, count: (rules[0].getFirstValue() as ICAL.Recur).count ?? undefined } }
      : // The rule's COUNT was used up before `rid` (an RDATE came after it): the rule must not start over.
        unchanged && !counted.length && master.hasProperty('rrule')
        ? { ...data, rrule: undefined }
        : data;
  const uid = newUid();
  for (const name of ['rrule', 'rdate', 'exdate', 'exrule', 'created', 'dtstamp', 'last-modified', 'sequence']) base.removeAllProperties(name);
  for (const c of [base, ...overrides]) c.updatePropertyWithValue('uid', uid);
  // Parsed again as one object, so each time is read in the zone its TZID names there.
  const draft = wrapCalendar(...root.getAllSubcomponents('vtimezone').map((z) => ICAL.Component.fromString(z.toString())), base, ...overrides);
  const created = parseIcs(draft.toString());
  const series = masterOf(created)!;
  series.updatePropertyWithValue('created', nowUtc());
  for (const prop of [...rules, ...later]) series.addProperty(prop);
  applyEventData(series, { ...carried, uid }, { rrule: true, first, from: rid });
  series.updatePropertyWithValue('sequence', 0);
  const occStart = dateToIcal(occ.start, zoneOf(masterStart), masterStart.isDate, masterStart);
  const moveFrom = rid.isDate
    ? occStart
    : ICAL.Time.fromData({ year: occStart.year, month: occStart.month, day: occStart.day, hour: rid.hour, minute: rid.minute, second: rid.second, isDate: false }, rid.zone);
  const move = seriesMover(moveFrom, series.getFirstPropertyValue('dtstart') as ICAL.Time, series.getFirstPropertyValue('rrule'));
  if (move) moveListed(series, move);
  // Later overrides go on in the new series, the clicked instance's own with
  // the edit made on it as well; one whose instance the new rule no longer
  // has is dropped, as the old series dropped it before.
  const carriedOverrides = created.getAllSubcomponents('vevent').filter((c) => c !== series);
  for (const o of carriedOverrides) {
    const r = o.getFirstPropertyValue('recurrence-id');
    if (!(r instanceof ICAL.Time)) {
      created.removeSubcomponent(o);
      continue;
    }
    const clicked = sameRecurrenceId(r, rid);
    followSeries(o, before, series, move);
    if (clicked) applyToException(o);
    touch(o, false);
  }
  const left = created.getAllSubcomponents('vevent').filter((c) => c !== series);
  const rids = left.map((o) => o.getFirstPropertyValue('recurrence-id') as ICAL.Time);
  const found = instancesOf(created, rids);
  left.forEach((o, i) => {
    if (!found.has(rids[i])) created.removeSubcomponent(o);
  });
  const ops: WriteOp[] = [{ type: 'update', url: obj.url, etag: obj.etag, data: serialize(root) }];
  ops.push({ type: 'create', calendarId: obj.calendarId, uid, data: serialize(created) });
  return ops;
}

export function deleteEvent(obj: ParsedObject, occ: Pick<Occurrence, 'recurrenceId'>, scope: EditScope): WriteOp[] {
  const root = cloneRoot(obj);
  const master = masterOf(root);
  if (!master && occ.recurrenceId && scope !== 'all') {
    // Single dates without their series: the one shown goes (and those after it), the others stay.
    const one = orphanFor(root, occ.recurrenceId)!;
    const from = momentOf(one.getFirstPropertyValue('recurrence-id'));
    for (const c of root.getAllSubcomponents('vevent')) {
      if (c === one || (scope === 'future' && momentOf(c.getFirstPropertyValue('recurrence-id')) >= from)) root.removeSubcomponent(c);
    }
    if (root.getFirstSubcomponent('vevent')) return [{ type: 'update', url: obj.url, etag: obj.etag, data: serialize(root) }];
  }
  if (!occ.recurrenceId || !master || scope === 'all') {
    return [{ type: 'delete', url: obj.url, etag: obj.etag }];
  }
  const rid = ridTime(master, occ.recurrenceId);
  const masterStart = master.getFirstPropertyValue('dtstart') as ICAL.Time;
  if (scope === 'future') {
    if (sameRecurrenceId(rid, masterStart)) return [{ type: 'delete', url: obj.url, etag: obj.etag }];
    endSeriesBefore(root, master, rid);
    return [{ type: 'update', url: obj.url, etag: obj.etag, data: serialize(root) }];
  }
  const exc = exceptionFor(root, rid);
  if (exc) root.removeSubcomponent(exc);
  const prop = new ICAL.Property('exdate');
  const tzid = rid.isDate ? undefined : rid.zone?.tzid;
  if (tzid && tzid !== 'UTC' && tzid !== 'floating') prop.setParameter('tzid', tzid);
  prop.resetType(rid.isDate ? 'date' : 'date-time');
  prop.setValue(rid);
  master.addProperty(prop);
  touch(master);
  return [{ type: 'update', url: obj.url, etag: obj.etag, data: serialize(root) }];
}

/**
 * Answers an invitation by setting the user's PARTSTAT. A reply is the
 * attendee's change, so SEQUENCE (which belongs to the organizer) stays put;
 * CalDAV servers with scheduling notify the organizer from this write.
 */
export function respondToEvent(
  obj: ParsedObject,
  occ: Pick<Occurrence, 'recurrenceId'>,
  self: ReadonlySet<string>,
  status: PartStat,
  scope: EditScope,
): WriteOp[] {
  const root = cloneRoot(obj);
  const master = masterOf(root);
  const reply = (comp: ICAL.Component) => {
    for (const p of comp.getAllProperties('attendee')) {
      if (!self.has(emailOf(p).toLowerCase())) continue;
      p.setParameter('partstat', status);
      p.removeParameter('rsvp');
    }
    touch(comp, false);
  };
  if (occ.recurrenceId && master && scope === 'single') reply(ensureException(root, master, ridTime(master, occ.recurrenceId)));
  else if (occ.recurrenceId && !master && scope === 'single') reply(orphanFor(root, occ.recurrenceId)!);
  else root.getAllSubcomponents('vevent').forEach(reply);
  return [{ type: 'update', url: obj.url, etag: obj.etag, data: serialize(root) }];
}

/** Copies an event into another calendar (used for "move" and "duplicate"). */
export function duplicateEventIcs(obj: ParsedObject, keepUid: boolean): { uid: string; data: string } {
  const root = cloneRoot(obj);
  const uid = keepUid ? obj.uid : newUid();
  for (const c of root.getAllSubcomponents('vevent')) {
    c.updatePropertyWithValue('uid', uid);
    if (!keepUid) {
      c.removeAllProperties('attendee');
      c.removeAllProperties('organizer');
      touch(c, false);
    }
  }
  return { uid, data: serialize(root) };
}
