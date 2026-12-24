// Daybook: what the title suggestions (ENH-4, titleSuggest.tsx) know: the
// events of the last two years by title, each with what its most recent
// event had: length, place, calendar, reminders, colour, participants and
// travel time. Built when a title field is first focused, in small chunks
// while the browser is idle (thousands of events never hold up typing), and
// built again after the data changes (the store's `revision`).
import ICAL from 'ical.js';
import { fold } from '@/lib/fold';
import { readEventData } from '@/lib/ical/events';
import { parseObject, type RawObject } from '@/lib/ical/parse';
import type { Attendee, EventData } from '@/lib/ical/types';
import { useData, isGeneratedCalendar, type Calendar } from '@/store/data';

export interface TitleSuggestion {
  /** The folded title: what is matched. */
  key: string;
  title: string;
  allDay: boolean;
  /** Minutes (whole days of 1440 for an all-day event). */
  duration: number;
  location: string;
  calendarId: string;
  alarms: number[];
  color?: string;
  attendees: Attendee[];
  travel?: number;
  /** When the event it comes from last took place (now for a series still going on): the most recent one wins. */
  at: number;
  /** How many events have the title. */
  count: number;
}

/** How far back events count. */
export const INDEX_YEARS = 2;
/** Objects read per idle moment. */
export const CHUNK = 150;

const YEAR_MS = 365.25 * 86400000;

/**
 * When the event of `comp` last took place, as far as the index cares: its
 * start, at most now; for a series without an end, now; for one with an
 * UNTIL, that (at most now). Rough for a series ended by COUNT (its start),
 * which only makes it count as older.
 */
export function lastTime(comp: ICAL.Component, start: Date, now: number): number {
  const rule = comp.getFirstPropertyValue('rrule');
  let at = start.getTime();
  if (rule instanceof ICAL.Recur) {
    if (rule.until) at = Math.max(at, rule.until.toJSDate().getTime());
    else if (!rule.count) at = now;
  }
  return Math.min(at, now);
}

/** The entry an event gives, or null for one without a title. */
export function entryOf(data: EventData, calendarId: string, at: number): TitleSuggestion | null {
  const title = data.title.trim();
  const key = fold(title);
  if (!key) return null;
  const minutes = Math.max(1, Math.round((data.end.getTime() - data.start.getTime()) / 60000));
  return {
    key,
    title,
    allDay: data.allDay,
    duration: data.allDay ? Math.max(1, Math.round(minutes / 1440)) * 1440 : minutes,
    location: data.location,
    calendarId,
    alarms: [...data.alarms],
    color: data.color,
    attendees: data.attendees.map((a) => ({ email: a.email, name: a.name, role: a.role })),
    travel: data.travel,
    at,
    count: 1,
  };
}

/** Adds an entry: the most recent event of a title gives what it suggests; the count adds up. */
export function addEntry(map: Map<string, TitleSuggestion>, entry: TitleSuggestion): void {
  const known = map.get(entry.key);
  if (!known) return void map.set(entry.key, entry);
  if (entry.at > known.at) map.set(entry.key, { ...entry, count: known.count + 1 });
  else known.count++;
}

/** The entry of one stored object, if it is an event of the last INDEX_YEARS. */
export function readEntry(raw: RawObject, now: number): TitleSuggestion | null {
  const obj = parseObject(raw);
  if (obj?.kind !== 'event') return null;
  const master = obj.root.getAllSubcomponents('vevent').find((c) => !c.hasProperty('recurrence-id')) ?? obj.root.getFirstSubcomponent('vevent');
  if (!master?.getFirstPropertyValue('dtstart')) return null;
  try {
    const data = readEventData(master);
    // The calendar shows "Hidden event" for it: its name is not given away while typing either.
    if (data.hidden) return null;
    const at = lastTime(master, data.start, now);
    if (at < now - INDEX_YEARS * YEAR_MS) return null;
    return entryOf(data, raw.calendarId, at);
  } catch {
    return null;
  }
}

/** The user's own calendars: not feeds, holidays or birthdays, and ones they can write in. */
export function ownCalendar(cal: Calendar): boolean {
  return cal.components.includes('VEVENT') && !cal.readOnly && !isGeneratedCalendar(cal);
}

type Idle = (run: () => void) => void;
const whenIdle: Idle = (run) => {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(run, { timeout: 500 });
  else setTimeout(run, 0);
};

let built: { revision: number; map: Map<string, TitleSuggestion> } | null = null;
let building: { revision: number; promise: Promise<Map<string, TitleSuggestion>> } | null = null;

/** The index of the store as it is, built (in chunks) if it is out of date. */
export function titleIndex(idle: Idle = whenIdle, now = Date.now()): Promise<Map<string, TitleSuggestion>> {
  const { revision, calendars, objects } = useData.getState();
  if (built?.revision === revision) return Promise.resolve(built.map);
  if (building?.revision === revision) return building.promise;
  const raws: RawObject[] = calendars.filter(ownCalendar).flatMap((c) => Object.values(objects[c.id] ?? {}));
  const promise = new Promise<Map<string, TitleSuggestion>>((resolve) => {
    const map = new Map<string, TitleSuggestion>();
    let i = 0;
    const step = () => {
      // Data that changed under the build makes it stale; the next ask builds anew.
      for (const end = Math.min(raws.length, i + CHUNK); i < end; i++) {
        const entry = readEntry(raws[i], now);
        if (entry) addEntry(map, entry);
      }
      if (i < raws.length) return idle(step);
      if (useData.getState().revision === revision) built = { revision, map };
      if (building?.revision === revision) building = null;
      resolve(map);
    };
    idle(step);
  });
  building = { revision, promise };
  return promise;
}

/** For tests: forgets the index. */
export function resetTitleIndex(): void {
  built = null;
  building = null;
}

/**
 * The suggestions for what is typed: titles that start with it first, then
 * those with a word that does, the most used and most recent first. Nothing
 * for less than two letters.
 */
export function suggestTitles(typed: string, map: Map<string, TitleSuggestion>, limit = 6): TitleSuggestion[] {
  const q = fold(typed.trim());
  if (q.length < 2) return [];
  const starts: TitleSuggestion[] = [];
  const words: TitleSuggestion[] = [];
  for (const entry of map.values()) {
    if (entry.key.startsWith(q)) starts.push(entry);
    else if (entry.key.includes(` ${q}`)) words.push(entry);
  }
  const order = (a: TitleSuggestion, b: TitleSuggestion) => b.count - a.count || b.at - a.at || a.title.localeCompare(b.title);
  return [...starts.sort(order), ...words.sort(order)].slice(0, limit);
}

/** What the form had and has, for telling the fields the user changed from the ones that can be filled. */
export interface AutofillContext {
  current: EventData;
  /** The form as it opened. */
  initial: EventData;
  calendarId: string;
  initialCalendarId: string;
  /** The reminders were changed by hand (the editor's own notion). */
  alarmsTouched: boolean;
  /** Calendars the event can be put in. */
  writable: readonly string[];
  /** What an earlier suggestion filled in: such a field may be filled again. */
  filled?: { patch: Partial<EventData>; calendarId?: string };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What picking `s` changes: the title as it was written, and every field the
 * user has not changed (it is as the form opened, or as an earlier pick left
 * it): length, place, calendar, reminders, colour, participants, travel
 * time. Never the date or the time it starts.
 */
export function autofill(s: TitleSuggestion, ctx: AutofillContext): { patch: Partial<EventData>; calendarId?: string } {
  const { current, initial, filled } = ctx;
  const untouched = <K extends keyof EventData>(k: K) => same(current[k], initial[k]) || (!!filled && k in filled.patch && same(current[k], filled.patch[k]));
  const patch: Partial<EventData> = { title: s.title };
  const length = current.end.getTime() - current.start.getTime();
  const lengthUntouched = length === initial.end.getTime() - initial.start.getTime() || (!!filled?.patch.end && same(current.end, filled.patch.end));
  if (lengthUntouched && current.allDay === s.allDay) patch.end = new Date(current.start.getTime() + s.duration * 60000);
  if (current.allDay && s.allDay && patch.end) {
    // Whole days on the calendar, whatever the clocks do in between.
    const days = Math.round(s.duration / 1440);
    patch.end = new Date(current.start.getFullYear(), current.start.getMonth(), current.start.getDate() + days);
  }
  if (untouched('location')) patch.location = s.location;
  if (untouched('color')) patch.color = s.color;
  if (untouched('travel')) patch.travel = s.travel;
  // An all-day event's reminders count from midnight: "9:00 on the day" would come nine hours into one at 9:00.
  if (current.allDay === s.allDay && (!ctx.alarmsTouched || (filled?.patch.alarms && same(current.alarms, filled.patch.alarms)))) patch.alarms = [...s.alarms];
  if (untouched('attendees') && s.attendees.length) patch.attendees = s.attendees.map((a) => ({ ...a }));
  const calendarUntouched = ctx.calendarId === ctx.initialCalendarId || (filled?.calendarId !== undefined && ctx.calendarId === filled.calendarId);
  const calendarId = calendarUntouched && s.calendarId !== ctx.calendarId && ctx.writable.includes(s.calendarId) ? s.calendarId : undefined;
  return { patch, ...(calendarId ? { calendarId } : {}) };
}
