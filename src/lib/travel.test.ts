import { describe, expect, it } from 'vitest';
import ICAL from 'ical.js';
import { createEventIcs, eventDataFor, expandEvent, updateEvent } from './ical/events';
import { parseIcs, parseObject } from './ical/parse';
import type { EventData, Occurrence } from './ical/types';
import { computeReminders, leaveNowReminder, toNativeReminder } from './reminders';
import { useData } from '@/store/data';
import { cleanTravel, leaveKeySuffix, leaveNowAt, parseTravel, readTravel, writeTravel } from './travel';

const base = (over: Partial<EventData> = {}): EventData => ({
  uid: 'gym',
  title: 'Gym',
  description: '',
  location: 'Main St 5',
  start: new Date(2026, 10, 12, 18),
  end: new Date(2026, 10, 12, 19, 15),
  allDay: false,
  timezone: 'Europe/Warsaw',
  alarms: [15],
  busy: true,
  attendees: [],
  categories: [],
  ...over,
});

const obj = (data: string, url = 'local://cal/gym.ics') => parseObject({ url, etag: '"1"', calendarId: 'local|cal', data })!;

describe('the travel time property', () => {
  // The same cases as TravelReminderTest.readsTravelTimeAsTheAppDoes on Android.
  it('reads whole minutes from 1 to 720, as Android does', () => {
    expect(parseTravel('30')).toBe(30);
    expect(parseTravel(' 45 ')).toBe(45);
    expect(parseTravel('1')).toBe(1);
    expect(parseTravel('720')).toBe(720);
    for (const bad of [null, undefined, '', '0', '721', '-5', '1.5', 'abc', 'PT30M', '99999']) expect(parseTravel(bad)).toBeUndefined();
    expect(cleanTravel(29.6)).toBe(30);
    expect(cleanTravel(Number.NaN)).toBeUndefined();
  });

  it('round-trips through the iCalendar text, and keeps a value it cannot read', () => {
    const ics = createEventIcs(base({ travel: 30 }));
    expect(ics).toMatch(/^X-PATRYKPRO-TRAVEL:30\r$/m);
    const o = obj(ics);
    const [occ] = expandEvent(o, new Date(2026, 10, 1), new Date(2026, 11, 1));
    expect(occ.travel).toBe(30);
    expect(eventDataFor(o, occ).travel).toBe(30);
    // "None" takes it away.
    const [cleared] = updateEvent(o, occ, { ...eventDataFor(o, occ), travel: undefined }, 'all');
    expect((cleared as { data: string }).data).not.toMatch(/X-PATRYKPRO-TRAVEL/);
    // Another client's value the app cannot read stays as written while it is not changed.
    const comp = new ICAL.Component('vevent');
    comp.updatePropertyWithValue('x-patrykpro-travel', 'soon');
    writeTravel(comp, undefined);
    expect(comp.getFirstPropertyValue('x-patrykpro-travel')).toBe('soon');
    expect(readTravel(comp)).toBeUndefined();
    writeTravel(comp, 45);
    expect(readTravel(comp)).toBe(45);
  });

  it('leaves the other unknown properties alone', () => {
    const ics = createEventIcs(base()).replace('END:VEVENT', 'X-OTHER-APP:keep me\r\nEND:VEVENT');
    const o = obj(ics);
    const [occ] = expandEvent(o, new Date(2026, 10, 1), new Date(2026, 11, 1));
    const [op] = updateEvent(o, occ, { ...eventDataFor(o, occ), travel: 15 }, 'all');
    const data = (op as { data: string }).data;
    expect(data).toMatch(/X-OTHER-APP:keep me/);
    expect(data).toMatch(/X-PATRYKPRO-TRAVEL:15/);
  });

  describe('in a repeating event', () => {
    const series = () => obj(createEventIcs(base({ rrule: { freq: 'WEEKLY', interval: 1 }, travel: 20 })), 'local://cal/series.ics');
    const nth = (o: ReturnType<typeof series>, n: number) => expandEvent(o, new Date(2026, 10, 1), new Date(2027, 0, 1))[n];

    it('gives one instance its own (this event)', () => {
      const o = series();
      const second = nth(o, 1);
      const [op] = updateEvent(o, second, { ...eventDataFor(o, second), travel: 45 }, 'single');
      const after = obj((op as { data: string }).data, 'local://cal/series.ics');
      const occs = expandEvent(after, new Date(2026, 10, 1), new Date(2027, 0, 1));
      expect(occs.map((x) => x.travel).slice(0, 3)).toEqual([20, 45, 20]);
    });

    it('changes all, and the instances that still had the old one (all events)', () => {
      const o = series();
      const second = nth(o, 1);
      // One instance moved on its own keeps the series' travel time…
      const [moved] = updateEvent(o, second, { ...eventDataFor(o, second), title: 'Gym (late)' }, 'single');
      const withOverride = obj((moved as { data: string }).data, 'local://cal/series.ics');
      const first = nth(withOverride, 0);
      const [op] = updateEvent(withOverride, first, { ...eventDataFor(withOverride, first), travel: 30 }, 'all');
      const after = obj((op as { data: string }).data, 'local://cal/series.ics');
      // …so it follows the change.
      expect(expandEvent(after, new Date(2026, 10, 1), new Date(2027, 0, 1)).slice(0, 3).map((x) => x.travel)).toEqual([30, 30, 30]);
    });

    it('carries it onto the new series (this and following)', () => {
      const o = series();
      const third = nth(o, 2);
      const ops = updateEvent(o, third, { ...eventDataFor(o, third), travel: 60 }, 'future');
      expect(ops.map((x) => x.type)).toEqual(['update', 'create']);
      const old = obj((ops[0] as { data: string }).data, 'local://cal/series.ics');
      const next = obj((ops[1] as { data: string }).data, 'local://cal/next.ics');
      expect(expandEvent(old, new Date(2026, 10, 1), new Date(2027, 0, 1)).map((x) => x.travel)).toEqual([20, 20]);
      expect(expandEvent(next, new Date(2026, 10, 1), new Date(2026, 11, 20))[0].travel).toBe(60);
      expect(parseIcs((ops[1] as { data: string }).data).toString()).toMatch(/X-PATRYKPRO-TRAVEL:60/);
    });
  });
});

describe('the "Leave now" reminder', () => {
  const start = new Date(2026, 10, 12, 18);

  // The same rule as ReminderSyncWorker.leaveNowAt (TravelReminderTest).
  it('fires at the start minus the travel time, unless a reminder already does', () => {
    expect(leaveNowAt(start, false, 30, [15])).toEqual(new Date(2026, 10, 12, 17, 30));
    expect(leaveNowAt(start, false, 30, [15, 30])).toBeNull();
    expect(leaveNowAt(start, true, 30, [])).toBeNull();
    expect(leaveNowAt(start, false, undefined, [])).toBeNull();
    expect(leaveNowAt(start, false, 0, [])).toBeNull();
    expect(leaveKeySuffix(30)).toBe('leave30');
  });

  const occ = (over: Partial<Occurrence> = {}): Occurrence => ({
    key: 'local://cal/gym.ics',
    objectUrl: 'local://cal/gym.ics',
    calendarId: 'cal',
    uid: 'gym',
    title: 'Gym',
    location: 'Main St 5',
    description: '',
    start,
    end: new Date(2026, 10, 12, 19, 15),
    allDay: false,
    busy: true,
    isRecurring: false,
    isException: false,
    alarms: [15],
    floating: false,
    travel: 30,
    ...over,
  });
  const from = new Date(2026, 10, 1);
  const end = new Date(2026, 11, 1);

  it('is titled and keyed as on Android', () => {
    const r = leaveNowReminder(occ(), 'cal', from, end)!;
    expect(r.title).toBe('Leave now: Gym');
    expect(r.location).toBe('Main St 5');
    expect(r.at).toEqual(new Date(2026, 10, 12, 17, 30));
    expect(r.start).toEqual(start);
    expect(r.key).toBe(`local://cal/gym.ics|${start.getTime()}|leave30`);
    expect(r.allDay).toBe(false);
  });

  it('never duplicates a reminder at the same moment, and has none for all-day events', () => {
    expect(leaveNowReminder(occ({ alarms: [30] }), 'cal', from, end)).toBeNull();
    // A trigger at a fixed instant that falls on the same moment counts too.
    expect(leaveNowReminder(occ({ alarms: [30], fixedAlarms: [30] }), 'cal', from, end)).toBeNull();
    expect(leaveNowReminder(occ({ allDay: true }), 'cal', from, end)).toBeNull();
    expect(leaveNowReminder(occ({ travel: undefined }), 'cal', from, end)).toBeNull();
  });

  it('is among the reminders the app schedules (web and, through the app, Android)', () => {
    const ics = createEventIcs(base({ travel: 30 }));
    const url = 'local://cal/gym.ics';
    useData.setState({ accounts: [], calendars: [{ id: 'cal', accountId: 'local', name: 'Cal', color: '#3366cc', components: ['VEVENT'], readOnly: false, visible: true, order: 0 }], objects: { cal: { [url]: { url, etag: '"1"', calendarId: 'cal', data: ics } } } });
    try {
      const out = computeReminders(new Date(2026, 10, 12, 12), 24 * 3600000);
      expect(out.map((r) => [r.title, r.at.getHours() * 60 + r.at.getMinutes()])).toEqual([
        ['Leave now: Gym', 17 * 60 + 30],
        ['Gym', 17 * 60 + 45],
      ]);
      expect(toNativeReminder(out[0])).toMatchObject({ title: 'Leave now: Gym', body: 'Main St 5', start: new Date(2026, 10, 12, 18).getTime() });
    } finally {
      useData.setState({ calendars: [], objects: {} });
    }
  });

  it('hides what a hidden event hides, follows the clock of a floating one, and keeps to the window', () => {
    const hidden = leaveNowReminder(occ({ hidden: true }), 'cal', from, end)!;
    expect(hidden.title).toBe('Leave now: Hidden event');
    expect(hidden.location).toBeUndefined();
    expect(leaveNowReminder(occ({ floating: true }), 'cal', from, end)!.floating).toBe(true);
    expect(leaveNowReminder(occ({ persistent: true }), 'cal', from, end)!.persistent).toBe(true);
    expect(leaveNowReminder(occ(), 'cal', new Date(2026, 10, 12, 17, 40), end)).toBeNull();
    expect(leaveNowReminder(occ({ title: '' }), 'cal', from, end)!.title).toBe('Leave now: (no title)');
  });
});
