// Daybook: the search over everything loaded (ENH-5): every year, not a
// window around today. Each stored object's text is folded once and kept
// while it is unchanged, so a keystroke compares strings rather than parsing:
// only objects whose text holds the words are read. A single event is found
// wherever it lies; a repeating one shows its next date, or else the most
// recent one found (around now, then from the series' start), within the filters.
//
// Filters: the kind (events, tasks), a calendar, tags, a stretch of time; the same
// can be typed: in:work (a calendar by the start of its name), tag:work, is:event,
// is:task, before:2024-01-01, after:2019-06-01.
import { addDays, addYears } from 'date-fns';
import { fold } from './fold';
import { expandEvent } from './ical/events';
import { mayOverlap, parseObject, type ParsedObject, type RawObject } from './ical/parse';
import type { Occurrence, Task } from './ical/types';
import { clearTagsCache, knownFoldedTags, objectCategories } from '@/daybook/tags';
import type { Calendar } from '@/store/data';

export type SearchKind = 'all' | 'events' | 'tasks';
export type SearchWhen = 'any' | 'upcoming' | 'past' | 'year' | 'custom';

export interface SearchFilters {
  kind: SearchKind;
  /** One calendar (also a hidden one), or all the visible ones. */
  calendarId?: string;
  when: SearchWhen;
  /** With `when` 'custom': the first and last day, as typed (yyyy-mm-dd), either may be empty. */
  from?: string;
  to?: string;
}

export const NO_FILTERS: SearchFilters = { kind: 'all', when: 'any' };

export interface ParsedQuery {
  /** The words searched for, folded, the filter words taken out. */
  text: string;
  kind?: SearchKind;
  /** in:… names these calendars (all whose name starts with it, or contains it). */
  calendarIds?: string[];
  /** tag:… keeps only items carrying every one of these tags (folded). */
  tags?: string[];
  after?: Date;
  before?: Date;
}

/** A date as typed in a filter word or field: yyyy-mm-dd (or yyyy-mm, yyyy), a local midnight. */
export function parseDay(text: string | undefined): Date | undefined {
  const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec((text ?? '').trim());
  if (!m) return undefined;
  const d = new Date(Number(m[1]), m[2] ? Number(m[2]) - 1 : 0, m[3] ? Number(m[3]) : 1);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** The query with its filter words read: in:, is:, before:, after:. A word that names nothing stays a word. */
export function parseQuery(raw: string, calendars: readonly Pick<Calendar, 'id' | 'name'>[] = []): ParsedQuery {
  const out: ParsedQuery = { text: '' };
  const words: string[] = [];
  // A value may be quoted: in:"work projects", with \" for a quote in it and \\ for a backslash.
  for (const m of raw.matchAll(/(\w+):"((?:[^"\\]|\\["\\]|\\(?!["\\]))*)"|(\S+)/g)) {
    const [whole, qKey, qValue] = m;
    const [key, value] = qKey ? [qKey, qValue.replace(/\\(["\\])/g, '$1')] : whole.includes(':') ? [whole.slice(0, whole.indexOf(':')), whole.slice(whole.indexOf(':') + 1)] : ['', ''];
    const k = key.toLowerCase();
    if (k === 'in' && value) {
      const v = fold(value);
      const exact = calendars.filter((c) => fold(c.name) === v);
      const prefix = calendars.filter((c) => fold(c.name).startsWith(v));
      const inside = calendars.filter((c) => fold(c.name).includes(v));
      const found = exact.length ? exact : prefix.length ? prefix : inside;
      if (found.length) {
        out.calendarIds = found.map((c) => c.id);
        continue;
      }
    } else if (k === 'is' && /^(event|events|task|tasks)$/i.test(value)) {
      out.kind = /^event/i.test(value) ? 'events' : 'tasks';
      continue;
    } else if (k === 'tag' && value.trim()) {
      (out.tags ??= []).push(fold(value.trim()));
      continue;
    } else if ((k === 'before' || k === 'after') && parseDay(value)) {
      out[k] = parseDay(value);
      continue;
    }
    words.push(whole);
  }
  out.text = fold(words.join(' ').trim());
  return out;
}

/** The stretch of time the filters ask for: from (inclusive) to (exclusive), either open. */
export function filterRange(filters: SearchFilters, parsed: ParsedQuery, now: Date): { from?: Date; to?: Date } {
  let from: Date | undefined;
  let to: Date | undefined;
  if (filters.when === 'upcoming') from = now;
  else if (filters.when === 'past') to = now;
  else if (filters.when === 'year') {
    from = addYears(now, -1);
    to = now;
  } else if (filters.when === 'custom') {
    from = parseDay(filters.from);
    const last = parseDay(filters.to);
    // The last day counts whole.
    to = last && new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1);
  }
  if (parsed.after && (!from || parsed.after > from)) from = parsed.after;
  if (parsed.before && (!to || parsed.before < to)) to = parsed.before;
  return { from, to };
}

/**
 * The title, place and notes of an object as a reader sees them: long lines joined again (they are broken
 * anywhere, also within a word), escaped punctuation as itself. Not the rest: "de" is in every DESCRIPTION
 * and "eu" in every Europe/Berlin, and each object found here is read and, if it repeats, worked out.
 */
function plainText(data: string): string {
  const lines = data.replace(/\r?\n[ \t]/g, '').match(/^(?:SUMMARY|LOCATION|DESCRIPTION)[;:][^\r\n]*/gim) ?? [];
  return lines.map((line) => line.slice(line.search(/[;:]/) + 1)).join(' ').replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? ' ' : c));
}

/** The folded text of each stored object, kept while its data is unchanged: typing refolds nothing. */
const foldedCache = new Map<string, { data: string; folded: string }>();
const MAX_FOLDED = 30000;

export function foldedData(key: string, data: string): string {
  const hit = foldedCache.get(key);
  if (hit && hit.data === data) return hit.folded;
  const cats = objectCategories(key, data);
  const base = plainText(data);
  const folded = fold(cats.length ? `${base} ${cats.join(' ').replace(/\n/g, ' ')}` : base);
  if (foldedCache.size >= MAX_FOLDED) foldedCache.clear();
  foldedCache.set(key, { data, folded });
  return folded;
}

/** Forgets the folded texts and cached tags (an account removed: its text must not stay in memory). */
export function clearSearchCache(): void {
  foldedCache.clear();
  clearTagsCache();
}

/** An occurrence's own folded text (title, place, description, tags); a single event's occurrence is kept by the parser, and so is this. */
const occText = new WeakMap<Occurrence, string>();
export function occurrenceText(o: Occurrence): string {
  let text = occText.get(o);
  if (text === undefined) {
    text = fold(`${o.title} ${o.location} ${o.description} ${(o.categories ?? []).join(' ')}`);
    occText.set(o, text);
  }
  return text;
}

/** Every word of the query is somewhere in the text (in any order). */
export function matchesAll(text: string, query: string): boolean {
  return query.split(/\s+/).every((w) => !w || text.includes(w));
}

const FAR_PAST = new Date(-8.64e15);
const FAR_FUTURE = new Date(8.64e15);

function repeats(obj: ParsedObject): boolean {
  const master = obj.root.getAllSubcomponents('vevent').find((c) => !c.hasProperty('recurrence-id'));
  return !!master && (master.hasProperty('rrule') || master.hasProperty('rdate'));
}

/** Whether there is anything to search for: two letters, or no words at all but a filter, which lists what it leaves ("is:task", "tag:work", a chosen calendar). */
export function searchable(query: ParsedQuery, filters: SearchFilters): boolean {
  if (query.text) return query.text.length >= 2;
  return !!(query.kind || query.calendarIds || query.tags?.length || query.after || query.before || filters.calendarId || filters.kind !== 'all' || (filters.when === 'custom' ? filters.from || filters.to : filters.when !== 'any'));
}

type TagMatcher = (tags: readonly string[]) => boolean;

/** Exact tag match (ignoring case and accents) when any known tag equals the wanted value, otherwise prefix match. */
function makeTagMatcher(wanted: readonly string[], known: ReadonlySet<string>): TagMatcher {
  const checks = wanted.map((value) => ({ value, exact: known.has(value) }));
  return (tags) => {
    if (!tags.length) return false;
    const folded = tags.map((t) => fold(t.trim()));
    return checks.every((c) => (c.exact ? folded.some((t) => t === c.value) : folded.some((t) => t.startsWith(c.value))));
  };
}

/** The occurrence a result shows: the next one to come, else the most recent. */
function shown(occs: Occurrence[], now: Date): Occurrence | undefined {
  let next: Occurrence | undefined;
  let last: Occurrence | undefined;
  for (const o of occs) {
    if (o.end >= now) {
      if (!next || o.start < next.start) next = o;
    } else if (!last || o.start > last.start) last = o;
  }
  return next ?? last;
}

/**
 * The occurrence of `obj` a search for `query` shows within [from, to), or
 * none. A repeating event is looked at around now first (2 years back, 3
 * ahead), then from the start of the series, then before `to`: never
 * expanded over its whole history.
 */
export function matchingOccurrence(obj: ParsedObject, query: string, now: Date, self?: ReadonlySet<string>, from?: Date, to?: Date, tagMatch?: TagMatcher): Occurrence | undefined {
  const lo = from ?? FAR_PAST;
  const hi = to ?? FAR_FUTURE;
  const match = (a: Date, b: Date): Occurrence | undefined => {
    if (a >= b) return undefined;
    try {
      return shown(
        expandEvent(obj, a, b, self).filter((o) => matchesAll(occurrenceText(o), query) && (!tagMatch || tagMatch(o.categories ?? []))),
        now,
      );
    } catch {
      return undefined;
    }
  };
  if (!repeats(obj)) return match(lo, hi);
  const max = (a: Date, b: Date) => (a > b ? a : b);
  const min = (a: Date, b: Date) => (a < b ? a : b);
  // Most repeat again soon, which saves working out the years around. A millisecond before now: one ending just now is still on.
  const soon = match(max(lo, new Date(now.getTime() - 1)), min(hi, addDays(now, 60)));
  if (soon && soon.end >= now) return soon;
  const around = match(max(lo, addYears(now, -2)), min(hi, addYears(now, 3)));
  if (around) return around;
  const dtstart = obj.root.getAllSubcomponents('vevent').find((c) => !c.hasProperty('recurrence-id'))?.getFirstPropertyValue('dtstart');
  const first = dtstart && typeof (dtstart as { toJSDate?: () => Date }).toJSDate === 'function' ? (dtstart as { toJSDate: () => Date }).toJSDate() : undefined;
  if (first) {
    const start = max(lo, first);
    const early = match(start, min(hi, addYears(start, 2)));
    if (early) return early;
  }
  if (to) return match(max(lo, addYears(to, -2)), to);
  return undefined;
}

export interface EventSearch {
  calendars: readonly Calendar[];
  objects: Record<string, Record<string, RawObject>>;
  self: ReadonlyMap<string, ReadonlySet<string>>;
  now: Date;
  query: ParsedQuery;
  filters: SearchFilters;
  limit?: number;
  /** Folded set of all known tags across events and tasks (computed from `objects` when omitted). */
  knownTags?: ReadonlySet<string>;
}

/** The calendars a search looks in: the one chosen, those in:… names, or every visible one. */
function searched(calendars: readonly Calendar[], kind: 'VEVENT' | 'VTODO', filters: SearchFilters, query: ParsedQuery): Calendar[] {
  return calendars.filter((c) => {
    if (!c.components.includes(kind)) return false;
    if (filters.calendarId) return c.id === filters.calendarId;
    if (query.calendarIds) return query.calendarIds.includes(c.id);
    return c.visible;
  });
}

/** The events matching, sorted (those to come first, soonest first; then the past, latest first), at most `limit`, and whether there were more. */
export function searchEvents({ calendars, objects, self, now, query, filters, limit = 50, knownTags }: EventSearch): { events: Occurrence[]; more: boolean } {
  const kind = query.kind ?? filters.kind;
  if (kind === 'tasks' || !searchable(query, filters)) return { events: [], more: false };
  const { from, to } = filterRange(filters, query, now);
  const words = query.text.split(/\s+/).filter(Boolean);
  const wantedTags = query.tags ?? [];
  const tagMatch = wantedTags.length ? makeTagMatcher(wantedTags, knownTags ?? knownFoldedTags(objects)) : undefined;
  const events: Occurrence[] = [];
  for (const cal of searched(calendars, 'VEVENT', filters, query)) {
    for (const raw of Object.values(objects[cal.id] ?? {})) {
      const key = `${cal.id}|${raw.url}`;
      const text = foldedData(key, raw.data);
      if (!words.every((w) => text.includes(w))) continue; // cheap prefilter
      if (wantedTags.length && !wantedTags.every((t) => text.includes(t))) continue; // cheap prefilter
      if (tagMatch && !tagMatch(objectCategories(key, raw.data))) continue;
      if (!mayOverlap(raw, from?.getTime() ?? -Infinity, to?.getTime() ?? Infinity)) continue;
      const obj = parseObject(raw);
      if (obj?.kind !== 'event') continue;
      const occ = matchingOccurrence(obj, query.text, now, self.get(cal.accountId), from, to, tagMatch);
      if (occ) events.push(occ);
    }
  }
  events.sort((a, b) => {
    const af = a.end >= now;
    const bf = b.end >= now;
    if (af !== bf) return af ? -1 : 1;
    return af ? a.start.getTime() - b.start.getTime() : b.start.getTime() - a.start.getTime();
  });
  return { events: events.slice(0, limit), more: events.length > limit };
}

function foldedTaskTags(tasks: readonly Task[]): Set<string> {
  const out = new Set<string>();
  for (const task of tasks) for (const tag of task.categories) out.add(fold(tag.trim()));
  return out;
}

/** The tasks matching: by title, notes and tags, in the calendars searched, due within the stretch of time (one without a date only without one). `tasks` holds those of hidden lists too. */
export function searchTasks(
  tasks: readonly Task[],
  calendars: readonly Calendar[],
  query: ParsedQuery,
  filters: SearchFilters,
  now: Date,
  limit = 30,
  knownTags?: ReadonlySet<string>,
): Task[] {
  const kind = query.kind ?? filters.kind;
  if (kind === 'events' || !searchable(query, filters)) return [];
  const { from, to } = filterRange(filters, query, now);
  const allowed = new Set(searched(calendars, 'VTODO', filters, query).map((c) => c.id));
  const tagMatch = query.tags?.length ? makeTagMatcher(query.tags, knownTags ?? foldedTaskTags(tasks)) : undefined;
  // One due on a day is due until that day is over.
  const within = (due: Date, allDay: boolean) => (allDay ? (!from || addDays(due, 1) > from) && (!to || addDays(due, 1) <= to) : (!from || due >= from) && (!to || due < to));
  return tasks
    .filter((x) => allowed.has(x.calendarId))
    .filter((x) => (from || to ? !!x.due && within(x.due, x.dueAllDay) : true))
    .filter((x) => !tagMatch || tagMatch(x.categories))
    .filter((x) => matchesAll(fold(`${x.title} ${x.description} ${x.categories.join(' ')}`), query.text))
    .slice(0, limit);
}
