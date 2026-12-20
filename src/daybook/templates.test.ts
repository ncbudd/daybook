import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EventData } from '@/lib/ical/types';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import {
  cleanTemplate,
  currentTemplates,
  deleteTemplate,
  eventFromTemplate,
  MAX_TEMPLATES,
  renameTemplate,
  ruleFor,
  saveTemplates,
  templateFrom,
  templatesOf,
  templateStart,
  uniqueName,
} from './templates';

const cal = (id: string, over: Partial<Calendar> = {}): Calendar => ({ id, accountId: 'dav', name: id, color: '#3366cc', components: ['VEVENT'], readOnly: false, visible: true, order: 0, ...over });

const gym = (over: Partial<EventData> = {}): EventData => ({
  uid: 'gym',
  title: 'Gym',
  description: 'Leg day',
  location: 'Main St 5',
  start: new Date(2026, 10, 9, 18),
  end: new Date(2026, 10, 9, 19, 15),
  allDay: false,
  timezone: 'Europe/Berlin',
  rrule: { freq: 'WEEKLY', interval: 1, byDay: ['MO', 'WE', 'FR'], until: new Date(2027, 0, 1) },
  alarms: [15],
  busy: true,
  color: '#ff0000',
  attendees: [{ email: 'ola@example.com', name: 'Ola', status: 'ACCEPTED', role: 'REQ-PARTICIPANT' }],
  organizer: { email: 'me@example.com' },
  categories: ['health'],
  travel: 20,
  ...over,
});

beforeEach(() => {
  useSettings.setState({ eventTemplates: undefined, defaultCalendarId: undefined });
  useData.setState({ calendars: [cal('home'), cal('work'), cal('feed', { readOnly: true })], accounts: [{ id: 'dav', kind: 'caldav', name: 'Me', email: 'me@example.com', useProxy: false } as never] });
});

afterEach(() => useData.setState({ calendars: [], accounts: [] }));

describe('saving a template', () => {
  it('keeps the event without its dates: title, length, time of day, place, calendar, reminders, rule, guests, colour, travel time', () => {
    const tpl = templateFrom(gym(), 'work', [], 'id1');
    expect(tpl).toEqual({
      id: 'id1',
      name: 'Gym',
      title: 'Gym',
      description: 'Leg day',
      location: 'Main St 5',
      allDay: false,
      duration: 75,
      startMinutes: 18 * 60,
      calendarId: 'work',
      alarms: [15],
      // The end date belongs to the dates.
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['MO', 'WE', 'FR'] },
      color: '#ff0000',
      // Nobody has answered the next one yet.
      attendees: [{ email: 'ola@example.com', name: 'Ola', role: 'REQ-PARTICIPANT' }],
      travel: 20,
      busy: true,
      categories: ['health'],
    });
    expect(JSON.parse(JSON.stringify(tpl))).toEqual(tpl);
  });

  it('names it after the title, apart from the others', () => {
    expect(uniqueName('Gym', ['gym', 'Gym (2)'])).toBe('Gym (3)');
    expect(uniqueName('  ', [])).toBe('(no title)');
    expect(templateFrom(gym({ allDay: true, start: new Date(2026, 10, 9), end: new Date(2026, 10, 11), rrule: undefined }), 'home').duration).toBe(2 * 1440);
  });

  it('reads back only what is a template, from a damaged or foreign store', () => {
    expect(templatesOf(undefined)).toEqual([]);
    expect(templatesOf('nope')).toEqual([]);
    const good = templateFrom(gym(), 'work', [], 'a');
    const list = templatesOf([good, { id: 'a', name: 'dupe' }, null, 42, { name: 'no id' }, { id: 'b', title: 'Bare', duration: -5, alarms: ['x', 10], attendees: [{ email: 'bad' }], rrule: { freq: 'HOURLY' }, travel: 9999 }]);
    expect(list.map((x) => x.id)).toEqual(['a', 'b']);
    expect(list[1]).toEqual({ id: 'b', name: 'Bare', title: 'Bare', description: '', location: '', allDay: false, duration: 30, alarms: [10], attendees: [], busy: true, categories: [] });
    expect(cleanTemplate({ id: 'c', allDay: true, duration: 100 })!.duration).toBe(1440);
    expect(templatesOf(Array.from({ length: MAX_TEMPLATES + 5 }, (_, i) => ({ id: String(i) })))).toHaveLength(MAX_TEMPLATES);
  });

  it('is renamed and deleted in the settings store', () => {
    saveTemplates([templateFrom(gym(), 'work', [], 'a'), templateFrom(gym({ title: 'Dentist' }), 'home', [], 'b')]);
    renameTemplate('a', '  Morning gym ');
    renameTemplate('b', '   ');
    expect(currentTemplates().map((x) => x.name)).toEqual(['Morning gym', 'Dentist']);
    expect(deleteTemplate('a')?.id).toBe('a');
    expect(currentTemplates().map((x) => x.id)).toEqual(['b']);
  });

  it('is kept by "Reset settings"', () => {
    saveTemplates([templateFrom(gym(), 'work', [], 'a')]);
    useSettings.getState().reset();
    expect(currentTemplates()).toHaveLength(1);
  });
});

describe('a new event from a template', () => {
  it('starts on the day in view at the template time, or the first of its weekly days from there', () => {
    // Tuesday 10 November 2026: Gym is Mon/Wed/Fri, so Wednesday.
    expect(templateStart({ allDay: false, startMinutes: 18 * 60, rrule: { freq: 'WEEKLY', interval: 1, byDay: ['MO', 'WE', 'FR'] } }, new Date(2026, 10, 10, 8))).toEqual(new Date(2026, 10, 11, 18));
    expect(templateStart({ allDay: false, startMinutes: 9 * 60 + 30 }, new Date(2026, 10, 10, 15))).toEqual(new Date(2026, 10, 10, 9, 30));
    expect(templateStart({ allDay: true }, new Date(2026, 10, 10, 15))).toEqual(new Date(2026, 10, 10));
    // DST fall-back (2026-10-25) and spring-forward (2027-03-28) keep the exact wall-clock hour.
    const fallBack = templateStart({ allDay: false, startMinutes: 9 * 60 }, new Date(2026, 9, 25));
    expect([fallBack.getDate(), fallBack.getHours(), fallBack.getMinutes()]).toEqual([25, 9, 0]);
    const springForward = templateStart({ allDay: false, startMinutes: 9 * 60 }, new Date(2027, 2, 28));
    expect([springForward.getDate(), springForward.getHours(), springForward.getMinutes()]).toEqual([28, 9, 0]);
  });

  it('moves a monthly or yearly rule onto the new date', () => {
    const start = new Date(2026, 10, 6);
    expect(ruleFor({ freq: 'MONTHLY', interval: 1, byMonthDay: [15] }, start)).toEqual({ freq: 'MONTHLY', interval: 1, byMonthDay: [6] });
    expect(ruleFor({ freq: 'MONTHLY', interval: 1, byDay: ['2TU'] }, start)).toEqual({ freq: 'MONTHLY', interval: 1, byDay: ['1FR'] });
    expect(ruleFor({ freq: 'YEARLY', interval: 1, byMonth: [3], byMonthDay: [14] }, start)).toEqual({ freq: 'YEARLY', interval: 1, byMonth: [11], byMonthDay: [6] });
    expect(ruleFor({ freq: 'WEEKLY', interval: 2, byDay: ['MO', 'WE'] }, start)).toEqual({ freq: 'WEEKLY', interval: 2, byDay: ['MO', 'WE'] });
    expect(ruleFor(undefined, start)).toBeUndefined();
  });

  it('has everything of the template, in its calendar while it can be written to', () => {
    const tpl = templateFrom(gym(), 'work', [], 'a');
    const { data, calendarId } = eventFromTemplate(tpl, new Date(2026, 10, 10));
    expect(calendarId).toBe('work');
    expect(data).toMatchObject({
      title: 'Gym',
      description: 'Leg day',
      location: 'Main St 5',
      start: new Date(2026, 10, 11, 18),
      end: new Date(2026, 10, 11, 19, 15),
      allDay: false,
      rrule: { freq: 'WEEKLY', interval: 1, byDay: ['MO', 'WE', 'FR'] },
      alarms: [15],
      color: '#ff0000',
      travel: 20,
      attendees: [{ email: 'ola@example.com', name: 'Ola', role: 'REQ-PARTICIPANT' }],
      organizer: { email: 'me@example.com', name: 'Me' },
      categories: ['health'],
    });
    expect(data.uid).not.toBe('gym');
    // A calendar gone (or read-only now): the default one.
    expect(eventFromTemplate({ ...tpl, calendarId: 'feed' }, new Date(2026, 10, 10)).calendarId).toBe('home');
    expect(eventFromTemplate({ ...tpl, allDay: true, duration: 2880 }, new Date(2026, 10, 10)).data).toMatchObject({ start: new Date(2026, 10, 11), end: new Date(2026, 10, 13) });
  });
});
