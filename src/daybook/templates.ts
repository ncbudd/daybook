// Daybook: event templates (ENH-13). "Save as template" in an event's More
// menu keeps the event without its dates: title, length (and time of day),
// place, calendar, reminders, repeat rule, participants, colour, travel time
// and the rest an event carries. "New from template" (the new-event menus,
// the phone's + button) opens the editor with all of it on the day in view.
//
// Kept in the settings store (`eventTemplates`), so they follow the device's
// storage rules (sessionStorage for a "not my device" sign-in) and are not
// sent anywhere. "Reset settings" leaves them alone, as it does a calendar's
// own reminders.
import { addDays, addMinutes, startOfDay } from 'date-fns';
import { t } from '@/i18n';
import { defaultEventCalendarId } from '@/lib/actions';
import { setMinutesOfDay } from '@/lib/date';
import { newUid } from '@/lib/ical/parse';
import { weekdayCode, weekdayPosition } from '@/lib/ical/recurrence';
import { localTimezone } from '@/lib/ical/timezone';
import type { Attendee, EventData, RecurrenceFreq, RecurrenceRule } from '@/lib/ical/types';
import { cleanTravel } from '@/lib/travel';
import { calendarsFor, useData } from '@/store/data';
import { useSettings } from '@/store/settings';

/** A repeat rule as a template keeps it: no end date (that belongs to the dates), a count is fine. */
export type TemplateRule = Omit<RecurrenceRule, 'until'>;

export interface EventTemplate {
  id: string;
  /** What the lists show; the event's title when saved, renamed in Settings. */
  name: string;
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  /** Length in minutes (whole days of 1440 for an all-day event). */
  duration: number;
  /** A timed event's time of day, in minutes past midnight. */
  startMinutes?: number;
  calendarId?: string;
  alarms: number[];
  rrule?: TemplateRule;
  color?: string;
  attendees: Attendee[];
  travel?: number;
  busy: boolean;
  categories: string[];
  url?: string;
  persistent?: boolean;
}

/** How many templates are kept. */
export const MAX_TEMPLATES = 50;
const MAX_TEXT = 2000;

const FREQS: readonly RecurrenceFreq[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
const str = (v: unknown, max = MAX_TEXT) => (typeof v === 'string' ? v.slice(0, max) : '');
const nums = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)) : []);

function cleanRule(v: unknown): TemplateRule | undefined {
  const r = v as Partial<RecurrenceRule> | null;
  if (!r || typeof r !== 'object' || !FREQS.includes(r.freq as RecurrenceFreq)) return undefined;
  const interval = typeof r.interval === 'number' && r.interval >= 1 ? Math.floor(r.interval) : 1;
  const out: TemplateRule = { freq: r.freq as RecurrenceFreq, interval };
  if (Array.isArray(r.byDay)) out.byDay = r.byDay.filter((d): d is string => typeof d === 'string' && /^[+-]?\d?(SU|MO|TU|WE|TH|FR|SA)$/.test(d));
  if (Array.isArray(r.byMonthDay)) out.byMonthDay = nums(r.byMonthDay);
  if (Array.isArray(r.byMonth)) out.byMonth = nums(r.byMonth);
  if (typeof r.count === 'number' && r.count >= 1) out.count = Math.floor(r.count);
  return out;
}

function cleanAttendees(v: unknown): Attendee[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((a): a is Attendee => !!a && typeof a === 'object' && typeof (a as Attendee).email === 'string' && (a as Attendee).email.includes('@'))
    .map((a) => ({ email: str(a.email, 320), ...(typeof a.name === 'string' && a.name ? { name: str(a.name, 200) } : {}), ...(typeof a.role === 'string' ? { role: a.role } : {}) }));
}

/** One stored template as the app can use it, or null for something else (a damaged or foreign store). */
export function cleanTemplate(v: unknown): EventTemplate | null {
  const x = v as Partial<EventTemplate> | null;
  if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !x.id) return null;
  const allDay = x.allDay === true;
  const duration = typeof x.duration === 'number' && Number.isFinite(x.duration) && x.duration > 0 ? Math.round(x.duration) : allDay ? 1440 : 30;
  const out: EventTemplate = {
    id: str(x.id, 100),
    name: str(x.name, 200) || str(x.title, 200),
    title: str(x.title, 255),
    description: str(x.description),
    location: str(x.location, 500),
    allDay,
    duration: allDay ? Math.max(1440, Math.round(duration / 1440) * 1440) : Math.min(duration, 14 * 1440),
    alarms: nums(x.alarms).slice(0, 10),
    attendees: cleanAttendees(x.attendees),
    busy: x.busy !== false,
    categories: Array.isArray(x.categories) ? x.categories.filter((c): c is string => typeof c === 'string').slice(0, 20) : [],
  };
  if (!allDay && typeof x.startMinutes === 'number' && x.startMinutes >= 0 && x.startMinutes < 1440) out.startMinutes = Math.floor(x.startMinutes);
  if (typeof x.calendarId === 'string' && x.calendarId) out.calendarId = x.calendarId;
  const rule = cleanRule(x.rrule);
  if (rule) out.rrule = rule;
  if (typeof x.color === 'string' && x.color) out.color = str(x.color, 40);
  const travel = cleanTravel(typeof x.travel === 'number' ? x.travel : undefined);
  if (travel) out.travel = travel;
  if (typeof x.url === 'string' && x.url) out.url = str(x.url);
  if (x.persistent === true) out.persistent = true;
  return out;
}

/** The templates in the settings, as the app can use them. */
export function templatesOf(value: unknown): EventTemplate[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: EventTemplate[] = [];
  for (const v of value) {
    const tpl = cleanTemplate(v);
    if (!tpl || seen.has(tpl.id)) continue;
    seen.add(tpl.id);
    out.push(tpl);
  }
  return out.slice(0, MAX_TEMPLATES);
}

export function currentTemplates(): EventTemplate[] {
  return templatesOf(useSettings.getState().eventTemplates);
}

/** `name`, or with " (2)", " (3)", … when another template has it. */
export function uniqueName(name: string, taken: readonly string[]): string {
  const base = name.trim() || t('grid.noTitle');
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const next = `${base} (${i})`;
    if (!used.has(next.toLowerCase())) return next;
  }
}

/** A template of an event (its dates left out), named after its title. */
export function templateFrom(data: EventData, calendarId: string, taken: readonly string[] = [], id = newUid()): EventTemplate {
  const minutes = Math.max(1, Math.round((data.end.getTime() - data.start.getTime()) / 60000));
  const days = Math.max(1, Math.round(minutes / 1440));
  const rule: TemplateRule | undefined = data.rrule ? cleanRule({ ...data.rrule, until: undefined }) : undefined;
  return cleanTemplate({
    id,
    name: uniqueName(data.title, taken),
    title: data.title,
    description: data.description,
    location: data.location,
    allDay: data.allDay,
    duration: data.allDay ? days * 1440 : minutes,
    startMinutes: data.allDay ? undefined : data.start.getHours() * 60 + data.start.getMinutes(),
    calendarId,
    alarms: [...data.alarms],
    rrule: rule,
    color: data.color,
    // A new invitation: nobody has answered it yet.
    attendees: data.attendees.map((a) => ({ email: a.email, name: a.name, role: a.role })),
    travel: data.travel,
    busy: data.busy,
    categories: [...data.categories],
    url: data.url,
    persistent: data.persistent,
  })!;
}

/**
 * The rule of a template for an event starting at `start`: a monthly or
 * yearly rule that names the day it was saved on names `start`'s instead
 * (the 15th becomes the 3rd, the 2nd Tuesday the 1st Friday); a weekly one
 * keeps its days (the start moves onto the first of them, see templateStart).
 */
export function ruleFor(rule: TemplateRule | undefined, start: Date): RecurrenceRule | undefined {
  if (!rule) return undefined;
  const out: RecurrenceRule = { ...rule, byDay: rule.byDay && [...rule.byDay], byMonthDay: rule.byMonthDay && [...rule.byMonthDay], byMonth: rule.byMonth && [...rule.byMonth] };
  if (rule.freq === 'MONTHLY' || rule.freq === 'YEARLY') {
    if (out.byMonthDay?.length === 1) out.byMonthDay = [start.getDate()];
    if (out.byDay?.length === 1 && /^[+-]?\d/.test(out.byDay[0])) out.byDay = [`${weekdayPosition(start)}${weekdayCode(start)}`];
    if (rule.freq === 'YEARLY' && out.byMonth?.length === 1) out.byMonth = [start.getMonth() + 1];
  }
  for (const k of ['byDay', 'byMonthDay', 'byMonth'] as const) if (!out[k]?.length) delete out[k];
  return out;
}

/** The day an event from a template starts on: `day`, or for a weekly rule with days the first of them from `day` on. */
export function templateStart(tpl: Pick<EventTemplate, 'allDay' | 'startMinutes' | 'rrule'>, day: Date): Date {
  let d = startOfDay(day);
  const days = tpl.rrule?.freq === 'WEEKLY' ? tpl.rrule.byDay?.filter((c) => /^(SU|MO|TU|WE|TH|FR|SA)$/.test(c)) : undefined;
  if (days?.length) for (let i = 0; i < 7 && !days.includes(weekdayCode(d)); i++) d = addDays(d, 1);
  return tpl.allDay ? d : setMinutesOfDay(d, tpl.startMinutes ?? 9 * 60);
}

/**
 * The new event's data and calendar from a template, on `day`. The calendar
 * is the template's while it can still be written to, else the default one.
 */
export function eventFromTemplate(tpl: EventTemplate, day: Date): { data: EventData; calendarId: string | undefined } {
  const { calendars, accounts } = useData.getState();
  const writable = calendarsFor('VEVENT', calendars).filter((c) => !c.readOnly);
  const calendarId = writable.some((c) => c.id === tpl.calendarId) ? tpl.calendarId : defaultEventCalendarId();
  const start = templateStart(tpl, day);
  const end = tpl.allDay ? addDays(start, Math.max(1, Math.round(tpl.duration / 1440))) : addMinutes(start, tpl.duration);
  const account = accounts.find((a) => a.id === calendars.find((c) => c.id === calendarId)?.accountId);
  const data: EventData = {
    uid: newUid(),
    title: tpl.title,
    description: tpl.description,
    location: tpl.location,
    start,
    end,
    allDay: tpl.allDay,
    timezone: localTimezone(),
    rrule: ruleFor(tpl.rrule, start),
    alarms: [...tpl.alarms],
    busy: tpl.busy,
    color: tpl.color,
    url: tpl.url,
    attendees: tpl.attendees.map((a) => ({ ...a })),
    // As the participants field does: the user's account organises an event with guests.
    organizer: tpl.attendees.length && account?.email ? { email: account.email, name: account.name } : undefined,
    categories: [...tpl.categories],
    ...(tpl.travel ? { travel: tpl.travel } : {}),
    ...(tpl.persistent ? { persistent: true } : {}),
  };
  return { data, calendarId };
}

/** Stores the templates (all of them, in this order). */
export function saveTemplates(list: EventTemplate[]): void {
  useSettings.getState().update({ eventTemplates: list.slice(0, MAX_TEMPLATES) });
}

export function renameTemplate(id: string, name: string): void {
  const list = currentTemplates();
  const clean = name.trim().slice(0, 200);
  if (!clean) return;
  saveTemplates(list.map((x) => (x.id === id ? { ...x, name: clean } : x)));
}

export function deleteTemplate(id: string): EventTemplate | undefined {
  const list = currentTemplates();
  const gone = list.find((x) => x.id === id);
  saveTemplates(list.filter((x) => x.id !== id));
  return gone;
}
