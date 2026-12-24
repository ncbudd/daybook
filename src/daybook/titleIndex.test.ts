import { afterEach, describe, expect, it } from 'vitest';
import { createEventIcs } from '@/lib/ical/events';
import type { EventData } from '@/lib/ical/types';
import { useData, type Calendar } from '@/store/data';
import { autofill, entryOf, INDEX_YEARS, resetTitleIndex, suggestTitles, titleIndex, type AutofillContext, type TitleSuggestion } from './titleIndex';

const NOW = new Date(2026, 10, 9, 12).getTime();

const event = (over: Partial<EventData> = {}): EventData => ({
  uid: `e${Math.random()}`,
  title: 'Gym',
  description: '',
  location: '',
  start: new Date(2026, 9, 5, 18),
  end: new Date(2026, 9, 5, 19, 15),
  allDay: false,
  timezone: 'Europe/Berlin',
  alarms: [],
  busy: true,
  attendees: [],
  categories: [],
  ...over,
});

const cal = (id: string, over: Partial<Calendar> = {}): Calendar => ({ id, accountId: 'local', name: id, color: '#3366cc', components: ['VEVENT'], readOnly: false, visible: true, order: 0, ...over });

function store(events: [string, EventData][], calendars = [cal('home'), cal('work')]) {
  const objects: Record<string, Record<string, { url: string; etag: string; calendarId: string; data: string }>> = {};
  events.forEach(([calendarId, data], i) => {
    const url = `local://${calendarId}/${i}.ics`;
    (objects[calendarId] ??= {})[url] = { url, etag: '"1"', calendarId, data: createEventIcs(data) };
  });
  useData.setState({ calendars, objects, revision: useData.getState().revision + 1 });
}

/** Runs the chunks at once, counting them. */
function sync() {
  let chunks = 0;
  const idle = (run: () => void) => {
    chunks++;
    run();
  };
  return { idle, chunks: () => chunks };
}

afterEach(() => {
  resetTitleIndex();
  useData.setState({ calendars: [], objects: {} });
});

describe('the title index', () => {
  it('gives away no hidden event', async () => {
    store([['home', event({ title: 'Ring for Alex', hidden: true })], ['home', event()]]);
    expect([...(await titleIndex(sync().idle, NOW)).keys()]).toEqual(['gym']);
  });

  it('keeps what the most recent event of a title had, and counts them', async () => {
    store([
      ['home', event({ start: new Date(2026, 5, 1, 7), end: new Date(2026, 5, 1, 8), location: 'Old gym', alarms: [10] })],
      ['work', event({ start: new Date(2026, 9, 5, 18), end: new Date(2026, 9, 5, 19, 15), location: 'Main St 5', alarms: [15], color: '#ff0000', travel: 20, attendees: [{ email: 'ola@example.com', name: 'Ola', status: 'ACCEPTED' }] })],
      ['home', event({ title: 'Dentist', start: new Date(2026, 8, 1, 9), end: new Date(2026, 8, 1, 10) })],
    ]);
    const map = await titleIndex(sync().idle, NOW);
    const gym = map.get('gym')!;
    expect(gym).toMatchObject({ title: 'Gym', duration: 75, location: 'Main St 5', calendarId: 'work', alarms: [15], color: '#ff0000', travel: 20, count: 2 });
    // A new invitation: nobody's answer carries over.
    expect(gym.attendees).toEqual([{ email: 'ola@example.com', name: 'Ola', role: 'REQ-PARTICIPANT' }]);
    expect(map.get('dentist')?.count).toBe(1);
  });

  it(`leaves out events older than ${INDEX_YEARS} years, feeds and read-only calendars, but not a series still going on`, async () => {
    store(
      [
        ['home', event({ title: 'Ancient', start: new Date(2023, 0, 1, 9), end: new Date(2023, 0, 1, 10) })],
        ['home', event({ title: 'Weekly yoga', start: new Date(2022, 0, 4, 9), end: new Date(2022, 0, 4, 10), rrule: { freq: 'WEEKLY', interval: 1 } })],
        ['feed', event({ title: 'Feed item' })],
        ['shared', event({ title: 'Shared item' })],
      ],
      [cal('home'), cal('feed', { subscriptionUrl: 'https://example.com/x.ics', readOnly: true }), cal('shared', { readOnly: true })],
    );
    const map = await titleIndex(sync().idle, NOW);
    expect([...map.keys()]).toEqual(['weekly yoga']);
    expect(map.get('weekly yoga')!.at).toBe(NOW);
  });

  it('is built in chunks, once per revision, and again after the data changes', async () => {
    store(Array.from({ length: 400 }, (_, i) => ['home', event({ title: `Event ${i}` })] as [string, EventData]));
    const first = sync();
    const map = await titleIndex(first.idle, NOW);
    expect(map.size).toBe(400);
    expect(first.chunks()).toBe(3);
    // Unchanged: the same index, no work.
    const again = sync();
    expect(await titleIndex(again.idle, NOW)).toBe(map);
    expect(again.chunks()).toBe(0);
    store([['home', event({ title: 'Only one' })]]);
    const rebuilt = await titleIndex(sync().idle, NOW);
    expect([...rebuilt.keys()]).toEqual(['only one']);
  });
});

describe('suggestions', () => {
  const entry = (title: string, count: number, at: number): TitleSuggestion => ({ ...entryOf(event({ title }), 'home', at)!, count });
  const map = new Map([entry('Gym', 5, 1), entry('Gym with Sam', 1, 2), entry('Lunch at the gym', 3, 3), entry('São Paulo trip', 1, 1), entry('Dentist', 1, 1)].map((e) => [e.key, e]));

  it('offers titles that start with what is typed first, then those with a word that does, from two letters on', () => {
    expect(suggestTitles('g', map)).toEqual([]);
    expect(suggestTitles('gy', map).map((s) => s.title)).toEqual(['Gym', 'Gym with Sam', 'Lunch at the gym']);
    expect(suggestTitles('SAO PAULO', map).map((s) => s.title)).toEqual(['São Paulo trip']);
    expect(suggestTitles('gy', map, 1)).toHaveLength(1);
  });
});

describe('filling in from a suggestion', () => {
  const s: TitleSuggestion = {
    ...entryOf(event({ location: 'Main St 5', alarms: [15], color: '#ff0000', travel: 20, attendees: [{ email: 'ola@example.com' }] }), 'work', NOW)!,
  };
  const initial = event({ title: '', start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 9, 30), alarms: [10] });
  const ctx = (over: Partial<AutofillContext> = {}): AutofillContext => ({ current: { ...initial, title: 'gy' }, initial, calendarId: 'home', initialCalendarId: 'home', alarmsTouched: false, writable: ['home', 'work'], ...over });

  it('fills the length, place, calendar, reminders, colour, guests and travel time, never the date', () => {
    const { patch, calendarId } = autofill(s, ctx());
    expect(patch).toMatchObject({ title: 'Gym', location: 'Main St 5', alarms: [15], color: '#ff0000', travel: 20, attendees: [{ email: 'ola@example.com' }] });
    expect(patch.start).toBeUndefined();
    expect(patch.end).toEqual(new Date(2026, 10, 12, 10, 15));
    expect(calendarId).toBe('work');
  });

  it('never overwrites what the user changed', () => {
    const current = { ...initial, title: 'gy', location: 'My place', end: new Date(2026, 10, 12, 11), color: '#00ff00', travel: 5 };
    const { patch, calendarId } = autofill(s, ctx({ current, calendarId: 'other', alarmsTouched: true }));
    expect(patch).toEqual({ title: 'Gym', attendees: [{ email: 'ola@example.com' }] });
    expect(calendarId).toBeUndefined();
  });

  it('may fill again what an earlier pick filled', () => {
    const first = autofill(s, ctx());
    const current = { ...initial, ...first.patch };
    const other: TitleSuggestion = { ...s, title: 'Gym class', location: 'Studio', calendarId: 'home', duration: 60 };
    const second = autofill(other, ctx({ current, calendarId: 'work', alarmsTouched: true, filled: first }));
    expect(second.patch.location).toBe('Studio');
    expect(second.patch.end).toEqual(new Date(2026, 10, 12, 10));
    expect(second.patch.alarms).toEqual([15]);
    expect(second.calendarId).toBe('home');
  });

  it('keeps an all-day event all-day, and a calendar that cannot be written to out', () => {
    const allDay = event({ allDay: true, start: new Date(2026, 10, 12), end: new Date(2026, 10, 13) });
    const trip: TitleSuggestion = { ...entryOf(event({ allDay: true, start: new Date(2026, 2, 28), end: new Date(2026, 2, 31) }), 'work', NOW)!, title: 'Trip' };
    const { patch } = autofill(trip, ctx({ current: allDay, initial: allDay }));
    expect(patch.end).toEqual(new Date(2026, 10, 15));
    // A timed suggestion leaves an all-day event's length alone.
    expect(autofill(s, ctx({ current: allDay, initial: allDay })).patch.end).toBeUndefined();
    expect(autofill(s, ctx({ writable: ['home'] })).calendarId).toBeUndefined();
  });

  it('leaves the reminders alone where one is all-day and the other has a time: they count from another moment', () => {
    const day = event({ allDay: true, start: new Date(2026, 10, 12), end: new Date(2026, 10, 13), alarms: [900] });
    expect(autofill(s, ctx({ current: day, initial: day })).patch.alarms).toBeUndefined();
    const trip: TitleSuggestion = { ...entryOf(event({ allDay: true, start: new Date(2026, 2, 28), end: new Date(2026, 2, 29), alarms: [-540] }), 'work', NOW)!, title: 'Trip' };
    expect(autofill(trip, ctx()).patch.alarms).toBeUndefined();
  });
});
