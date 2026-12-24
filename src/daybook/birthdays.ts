// Daybook: the birthdays of the Fastmail contacts as a read-only calendar.
//
// It is generated on this device from the contacts' copy (src/daybook/contacts.ts),
// the way holiday calendars are: a local read-only calendar whose events are
// kept in the device's store, so it works offline, is never sent to a server
// (a local account has no backend and the calendar is read-only), and goes
// through the same paths as every other calendar for the grids, search and
// the home-screen widget. It has no notifications, as holidays have none.
//
// One all-day event per person and year, a few years around the present, so
// that 29 February can fall on 28 February in the years that have no 29th.
// The title is "Anna's birthday"; with a known year of birth the event also
// carries the date it counts from, and the grids and cards add the age
// ("Anna's birthday (36)", "Turns 36") through the milestone helpers.
import { contactsAccount, loadContacts, useContacts, type Contact } from '@/daybook/contacts';
import { createEventIcs } from '@/lib/ical/events';
import type { RawObject } from '@/lib/ical/parse';
import { t as translate } from '@/i18n';
import { useData } from '@/store/data';

export const BIRTHDAY_COLOR = '#d86a82';
const YEARS_BACK = 1;
const YEARS_AHEAD = 3;

export interface BirthdayEvent {
  uid: string;
  name: string;
  /** The day in that year (28 February for a 29 February birthday in a year without one). */
  date: Date;
  /** The date of birth when the year is known. */
  since?: Date;
}

/** Contacts that have a birthday, one entry per name and day (the same person in two address books is one). */
export function withBirthdays(contacts: readonly Contact[]): (Contact & Required<Pick<Contact, 'birthday'>>)[] {
  const days = new Map<string, (Contact & Required<Pick<Contact, 'birthday'>>)[]>();
  for (const c of contacts) {
    if (!c.birthday || !c.name.trim()) continue;
    const key = `${c.name.trim().toLowerCase()}|${c.birthday.month}|${c.birthday.day}`;
    const known = days.get(key) ?? [];
    const { year } = c.birthday;
    if (known.some((k) => k.birthday.year === year || !year)) continue;
    // Written down without the year in one address book and with it in the other: the same person, whose age is known.
    const yearless = known.findIndex((k) => !k.birthday.year);
    known.splice(yearless < 0 ? known.length : yearless, yearless < 0 ? 0 : 1, c as Contact & Required<Pick<Contact, 'birthday'>>);
    days.set(key, known);
  }
  return [...days.values()].flat();
}

/** A short stable key for a name, month and day (so that an event keeps its UID from one generation to the next). */
function keyOf(name: string, month: number, day: number): string {
  let h = 5381;
  for (const ch of `${name.trim().toLowerCase()}|${month}|${day}`) h = ((h * 33) ^ ch.codePointAt(0)!) >>> 0;
  return h.toString(36);
}

/** The birthday events for `years` (inclusive), for the contacts that have one. */
export function birthdayEvents(contacts: readonly Contact[], fromYear: number, toYear: number): BirthdayEvent[] {
  const out: BirthdayEvent[] = [];
  const used = new Map<string, number>();
  for (const c of withBirthdays(contacts)) {
    const { month, day, year } = c.birthday;
    const base = keyOf(c.name, month, day);
    // Two people with the same name and day get different UIDs.
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    const key = n ? `${base}-${n}` : base;
    const since = year ? new Date(year, month - 1, day) : undefined;
    for (let y = fromYear; y <= toYear; y++) {
      // A year before the person was born has no birthday.
      if (year && y < year) continue;
      // Born on 29 February: the 28th in a year that has no 29th.
      const date = month === 2 && day === 29 && !isLeap(y) ? new Date(y, 1, 28) : new Date(y, month - 1, day);
      out.push({ uid: `birthday-${key}-${y}@daybook`, name: c.name.trim(), date, ...(since ? { since } : {}) });
    }
  }
  return out;
}

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** The objects of the calendar `calendarId` for `events`, keyed by their local URL. */
export function birthdayObjects(calendarId: string, events: readonly BirthdayEvent[], title: (name: string) => string): Record<string, RawObject> {
  const map: Record<string, RawObject> = {};
  for (const e of events) {
    const url = `birthday://${calendarId}/${e.uid}`;
    const data = createEventIcs({
      uid: e.uid,
      title: title(e.name),
      description: '',
      location: '',
      start: e.date,
      end: new Date(e.date.getFullYear(), e.date.getMonth(), e.date.getDate() + 1),
      allDay: true,
      timezone: 'floating',
      alarms: [],
      busy: false,
      attendees: [],
      categories: [],
      ...(e.since ? { since: e.since } : {}),
    });
    map[url] = { url, etag: String(data.length), calendarId, data };
  }
  return map;
}

/** What the generated events depend on: written again when it changes. */
export function birthdaysVersion(contacts: readonly Contact[], lang: string, year: number): string {
  let h = 5381;
  for (const c of withBirthdays(contacts)) {
    for (const ch of `${c.name}|${c.birthday.month}|${c.birthday.day}|${c.birthday.year ?? ''};`) h = ((h * 33) ^ ch.codePointAt(0)!) >>> 0;
  }
  return `${lang}:${year}:${h.toString(36)}`;
}

/** The birthdays calendar, if there is one. */
export function birthdayCalendar() {
  return useData.getState().calendars.find((c) => c.birthdays);
}

/** Generates the calendar's events from the contacts now, unless they are up to date. */
export function syncBirthdays(now = new Date()): void {
  const data = useData.getState();
  const cal = birthdayCalendar();
  if (!cal || !data.hydrated) return;
  const { contacts, loaded } = useContacts.getState();
  // Until the copy of the contacts has been read the calendar is left as it was: an empty list is not "no birthdays".
  if (!loaded) return;
  const lang = 'en';
  const year = now.getFullYear();
  const version = birthdaysVersion(contacts, lang, year);
  const missing = !(cal.id in data.objects);
  if (cal.birthdaysVersion === version && !missing) return;
  const events = birthdayEvents(contacts, year - YEARS_BACK, year + YEARS_AHEAD);
  data.setBirthdayObjects(cal.id, birthdayObjects(cal.id, events, (name) => translate('birthdays.title', { name })), version);
}

/** Switches the birthdays calendar on (adding it) or off (removing it). Resolves to whether it is on. */
export async function setBirthdaysOn(on: boolean): Promise<boolean> {
  const data = useData.getState();
  const cal = birthdayCalendar();
  if (on) {
    // Contacts come only from a Fastmail account: without one the calendar would stay empty for good.
    if (!cal && !contactsAccount(data.accounts)) return false;
    if (!cal) data.addBirthdayCalendar({ name: translate('birthdays.calendarName'), color: BIRTHDAY_COLOR });
    // The contacts may be from before birthdays were kept; fetch them again, then draw.
    syncBirthdays();
    void loadContacts(true).then(() => syncBirthdays());
    return true;
  }
  if (cal) await data.deleteCalendar(cal.id);
  return false;
}

/** Keeps the calendar up to date as the contacts, the stored data or the language change. Returns a function that stops. */
export function startBirthdaySync(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => syncBirthdays(), 0);
  };
  const stops = [useContacts.subscribe(soon), useData.subscribe((s, prev) => s.hydrated !== prev.hydrated || s.calendars !== prev.calendars ? soon() : undefined)];
  soon();
  return () => {
    clearTimeout(timer);
    for (const stop of stops) stop();
  };
}
