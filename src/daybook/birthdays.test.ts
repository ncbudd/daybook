import { afterEach, describe, expect, it } from 'vitest';
import { parseBday } from './bday';
import { birthdayEvents, birthdayObjects, birthdaysVersion, setBirthdaysOn, syncBirthdays, withBirthdays } from './birthdays';
import { parseVCards, useContacts, type Contact } from './contacts';
import { isGeneratedCalendar, useData } from '@/store/data';
import { parseObject } from '@/lib/ical/parse';
import { expandEvent } from '@/lib/ical/events';
import { titleWithYears, milestoneOf } from '@/lib/milestone';
import { useSettings } from '@/store/settings';

describe('parseBday', () => {
  it('reads the shapes contact apps write', () => {
    expect(parseBday('1990-05-12')).toEqual({ month: 5, day: 12, year: 1990 });
    expect(parseBday('19900512')).toEqual({ month: 5, day: 12, year: 1990 });
    expect(parseBday('--0512')).toEqual({ month: 5, day: 12 });
    expect(parseBday('--05-12')).toEqual({ month: 5, day: 12 });
    expect(parseBday('1990-05-12T00:00:00Z')).toEqual({ month: 5, day: 12, year: 1990 });
    expect(parseBday('19900512T000000')).toEqual({ month: 5, day: 12, year: 1990 });
    expect(parseBday(' 1990-05-12 ')).toEqual({ month: 5, day: 12, year: 1990 });
  });

  it('takes the placeholder years as no year', () => {
    expect(parseBday('1604-05-12')).toEqual({ month: 5, day: 12 });
    expect(parseBday('0000-05-12')).toEqual({ month: 5, day: 12 });
    expect(parseBday('00000512')).toEqual({ month: 5, day: 12 });
    expect(parseBday('0001-05-12')).toEqual({ month: 5, day: 12 });
    expect(parseBday('1900-05-12', 'X-APPLE-OMIT-YEAR=1900')).toEqual({ month: 5, day: 12 });
    expect(parseBday('1900-05-12')).toEqual({ month: 5, day: 12, year: 1900 });
  });

  it('refuses what is not a date', () => {
    for (const bad of ['', 'May 12', '1990-13-01', '1990-02-30', '--1301', '--0431', '12/05/1990', '1990-5-12', 'T120000']) expect(parseBday(bad), bad).toBeUndefined();
    // A birth year in the future is a mistake: kept as a day without a year.
    expect(parseBday('2999-05-12')).toEqual({ month: 5, day: 12 });
  });

  it('accepts 29 February', () => {
    expect(parseBday('--0229')).toEqual({ month: 2, day: 29 });
    expect(parseBday('1992-02-29')).toEqual({ month: 2, day: 29, year: 1992 });
  });
});

describe('BDAY in a vCard', () => {
  const card = (lines: string[]) => ['BEGIN:VCARD', 'VERSION:3.0', ...lines, 'END:VCARD'].join('\r\n');

  it('keeps the birthday of a contact with an address, and of one that has nothing else', () => {
    const contacts = parseVCards(
      [
        card(['FN:Anna Kowalska', 'EMAIL:anna@example.com', 'BDAY:1990-05-12']),
        card(['FN:Ben Only', 'BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-04']),
        card(['FN:No Birthday', 'EMAIL:nb@example.com']),
        card(['FN:Nothing At All']),
        card(['FN:Bad Date', 'EMAIL:bad@example.com', 'BDAY:soon']),
      ].join('\r\n'),
    );
    expect(contacts).toEqual([
      { name: 'Anna Kowalska', emails: ['anna@example.com'], addresses: [], birthday: { month: 5, day: 12, year: 1990 } },
      { name: 'Ben Only', emails: [], addresses: [], birthday: { month: 3, day: 4 } },
      { name: 'No Birthday', emails: ['nb@example.com'], addresses: [] },
      { name: 'Bad Date', emails: ['bad@example.com'], addresses: [] },
    ]);
  });

  it('reads a folded BDAY line and the grouped form', () => {
    const [c] = parseVCards(card(['FN:Folded', 'item1.BDAY;VALUE=date:--0', ' 229']));
    expect(c.birthday).toEqual({ month: 2, day: 29 });
  });
});

const contact = (name: string, birthday?: Contact['birthday']): Contact => ({ name, emails: [], addresses: [], ...(birthday ? { birthday } : {}) });

describe('birthdayEvents', () => {
  it('makes one event per person and year, leaving out people with no birthday and years before the birth', () => {
    const events = birthdayEvents([contact('Anna', { month: 5, day: 12, year: 2025 }), contact('Ben', { month: 3, day: 4 }), contact('Nobody')], 2024, 2026);
    expect(events.map((e) => `${e.name} ${e.date.getFullYear()}-${e.date.getMonth() + 1}-${e.date.getDate()}`)).toEqual(['Anna 2025-5-12', 'Anna 2026-5-12', 'Ben 2024-3-4', 'Ben 2025-3-4', 'Ben 2026-3-4']);
    expect(events[0].since).toEqual(new Date(2025, 4, 12));
    expect(events[2].since).toBeUndefined();
  });

  it('moves a 29 February birthday to 28 February in the years that have no 29th', () => {
    const events = birthdayEvents([contact('Leap', { month: 2, day: 29, year: 1992 })], 2023, 2028);
    expect(events.map((e) => `${e.date.getFullYear()}-${e.date.getMonth() + 1}-${e.date.getDate()}`)).toEqual(['2023-2-28', '2024-2-29', '2025-2-28', '2026-2-28', '2027-2-28', '2028-2-29']);
    // 1900 and 2100 are not leap years either.
    expect(birthdayEvents([contact('Leap', { month: 2, day: 29 })], 2100, 2100)[0].date.getDate()).toBe(28);
  });

  it('gives the same UID to the same person every time, and different ones to two people with one name and day', () => {
    const a = birthdayEvents([contact('Sam', { month: 1, day: 1 })], 2026, 2026);
    const b = birthdayEvents([contact('Sam', { month: 1, day: 1 })], 2026, 2026);
    expect(a[0].uid).toBe(b[0].uid);
    const two = birthdayEvents([contact('Sam', { month: 1, day: 1, year: 1980 }), contact('Sam', { month: 1, day: 1, year: 1981 })], 2026, 2026);
    expect(new Set(two.map((e) => e.uid)).size).toBe(2);
  });

  it('counts a person in two address books once', () => {
    expect(withBirthdays([contact('Anna', { month: 5, day: 12 }), contact('anna ', { month: 5, day: 12 })])).toHaveLength(1);
    // Written with the year in one of them only: the age is known then.
    const [yearless, full] = [contact('Anna', { month: 5, day: 12 }), contact('Anna', { month: 5, day: 12, year: 1990 })];
    for (const both of [[yearless, full], [full, yearless]]) expect(withBirthdays(both).map((c) => c.birthday.year)).toEqual([1990]);
  });
});

describe('birthday objects', () => {
  it('are all-day events titled for the person, that say how old someone turns when the year is known', () => {
    const [event] = birthdayEvents([contact('Anna', { month: 5, day: 12, year: 1990 })], 2026, 2026);
    const map = birthdayObjects('local|b', [event], (name) => `${name}'s birthday`);
    const raw = Object.values(map)[0];
    expect(raw.url.startsWith('birthday://local|b/')).toBe(true);
    const obj = parseObject(raw);
    expect(obj?.kind).toBe('event');
    const [occ] = expandEvent(obj as Parameters<typeof expandEvent>[0], new Date(2026, 4, 1), new Date(2026, 5, 1), new Set());
    expect(occ.title).toBe("Anna's birthday");
    expect(occ.allDay).toBe(true);
    expect(occ.start).toEqual(new Date(2026, 4, 12));
    expect(occ.alarms).toEqual([]);
    expect(milestoneOf(occ, occ.start)).toEqual({ kind: 'birthday', years: 36 });
    expect(titleWithYears(occ)).toBe("Anna's birthday (36)");
  });

  it('shows no age without a known year', () => {
    const [event] = birthdayEvents([contact('Ben', { month: 3, day: 4 })], 2026, 2026);
    const obj = parseObject(Object.values(birthdayObjects('local|b', [event], (n) => `${n}'s birthday`))[0]);
    const [occ] = expandEvent(obj as Parameters<typeof expandEvent>[0], new Date(2026, 2, 1), new Date(2026, 3, 1), new Set());
    expect(titleWithYears(occ)).toBe("Ben's birthday");
  });

  it('shows the age a 29 February person turns on 28 February', () => {
    const events = birthdayEvents([contact('Leap', { month: 2, day: 29, year: 1992 })], 2027, 2027);
    const obj = parseObject(Object.values(birthdayObjects('local|b', events, (n) => `${n}'s birthday`))[0]);
    const [occ] = expandEvent(obj as Parameters<typeof expandEvent>[0], new Date(2027, 1, 1), new Date(2027, 2, 1), new Set());
    expect(occ.start).toEqual(new Date(2027, 1, 28));
    expect(titleWithYears(occ)).toBe("Leap's birthday (35)");
  });
});

describe('the birthdays calendar', () => {
  afterEach(() => {
    useData.setState({ calendars: [], objects: {}, hydrated: false });
    useContacts.setState({ contacts: [], fetchedAt: 0, loaded: false });
  });

  const FASTMAIL = { id: 'fm', kind: 'caldav' as const, name: 'Fastmail', serverUrl: 'https://caldav.fastmail.com', managed: true };
  const setup = (contacts: Contact[], accounts: (typeof FASTMAIL)[] = [FASTMAIL]) => {
    useSettings.setState({});
    useData.setState({ calendars: [], objects: {}, hydrated: true, accounts: accounts as never });
    useContacts.setState({ contacts, fetchedAt: Date.now(), loaded: true });
  };

  it('is read-only and generated, so it is kept out of the places that write to a server', () => {
    setup([contact('Anna', { month: 5, day: 12, year: 1990 })]);
    const cal = useData.getState().addBirthdayCalendar({ name: 'Birthdays', color: '#d86a82' });
    expect(cal).toMatchObject({ readOnly: true, birthdays: true, accountId: 'local', components: ['VEVENT'], visible: true });
    expect(isGeneratedCalendar(cal)).toBe(true);
  });

  it('is filled from the contacts, once, and again when they change or the year turns', () => {
    setup([contact('Anna', { month: 5, day: 12, year: 1990 })]);
    const cal = useData.getState().addBirthdayCalendar({ name: 'Birthdays', color: '#d86a82' });
    syncBirthdays(new Date(2026, 10, 9));
    const first = useData.getState().objects[cal.id];
    expect(Object.keys(first)).toHaveLength(5); // 2025 to 2029
    const version = useData.getState().calendars[0].birthdaysVersion;
    syncBirthdays(new Date(2026, 10, 9));
    expect(useData.getState().objects[cal.id]).toBe(first);
    useContacts.setState({ contacts: [contact('Anna', { month: 5, day: 12, year: 1990 }), contact('Ben', { month: 3, day: 4 })] });
    syncBirthdays(new Date(2026, 10, 9));
    expect(Object.keys(useData.getState().objects[cal.id])).toHaveLength(10);
    expect(useData.getState().calendars[0].birthdaysVersion).not.toBe(version);
    syncBirthdays(new Date(2027, 0, 2));
    expect(Object.keys(useData.getState().objects[cal.id]).some((u) => u.includes('-2030@'))).toBe(true);
  });

  it('is left alone until the contacts have been read, so an empty first read does not wipe it', () => {
    setup([contact('Anna', { month: 5, day: 12 })]);
    const cal = useData.getState().addBirthdayCalendar({ name: 'Birthdays', color: '#d86a82' });
    syncBirthdays(new Date(2026, 10, 9));
    const had = useData.getState().objects[cal.id];
    useContacts.setState({ contacts: [], loaded: false });
    syncBirthdays(new Date(2026, 10, 9));
    expect(useData.getState().objects[cal.id]).toBe(had);
  });

  it('ignores an attempt to fill a calendar that is not the birthdays one', () => {
    setup([]);
    useData.setState({ calendars: [{ id: 'local|x', accountId: 'local', name: 'X', color: '#000', components: ['VEVENT'], readOnly: false, visible: true, order: 0 }] });
    useData.getState().setBirthdayObjects('local|x', { u: { url: 'u', etag: '1', calendarId: 'local|x', data: '' } }, 'v');
    expect(useData.getState().objects['local|x']).toBeUndefined();
  });

  it('is switched on by adding it and off by deleting it', async () => {
    setup([contact('Anna', { month: 5, day: 12 })]);
    expect(await setBirthdaysOn(true)).toBe(true);
    expect(useData.getState().calendars.filter((c) => c.birthdays)).toHaveLength(1);
    // Switching on twice does not add a second.
    await setBirthdaysOn(true);
    expect(useData.getState().calendars.filter((c) => c.birthdays)).toHaveLength(1);
    expect(await setBirthdaysOn(false)).toBe(false);
    expect(useData.getState().calendars.filter((c) => c.birthdays)).toHaveLength(0);
  });

  it('is not added when no account can supply contacts', async () => {
    setup([], []);
    expect(await setBirthdaysOn(true)).toBe(false);
    expect(useData.getState().calendars.filter((c) => c.birthdays)).toHaveLength(0);
  });

  it('changes version with the contacts, the language and the year only', () => {
    const a = [contact('Anna', { month: 5, day: 12 })];
    const v = birthdaysVersion(a, 'en', 2026);
    expect(birthdaysVersion([...a, contact('Nobody')], 'en', 2026)).toBe(v);
    expect(birthdaysVersion(a, 'de', 2026)).not.toBe(v);
    expect(birthdaysVersion(a, 'en', 2027)).not.toBe(v);
    expect(birthdaysVersion([contact('Anna', { month: 5, day: 13 })], 'en', 2026)).not.toBe(v);
  });
});
