import { describe, expect, it } from 'vitest';
import { createEventIcs } from './ical/events';
import { parseObject, type RawObject } from './ical/parse';
import { emptyTask } from './ical/tasks';
import type { EventData, Task } from './ical/types';
import { fold, foldWithMap, splitMatch } from './fold';
import { clearSearchCache, filterRange, foldedData, matchingOccurrence, NO_FILTERS, parseDay, parseQuery, searchable, searchEvents, searchTasks, type SearchFilters } from './searchIndex';
import { objectCategories } from '@/daybook/tags';
import type { Calendar } from '@/store/data';

const NOW = new Date(2026, 10, 9, 12);

const event = (over: Partial<EventData> = {}): EventData => ({
  uid: `e${Math.random()}`,
  title: 'Dentist',
  description: '',
  location: '',
  start: new Date(2019, 2, 14, 9),
  end: new Date(2019, 2, 14, 10),
  allDay: false,
  timezone: 'Europe/Berlin',
  alarms: [],
  busy: true,
  attendees: [],
  categories: [],
  ...over,
});

const cal = (id: string, name: string, over: Partial<Calendar> = {}): Calendar => ({ id, accountId: 'local', name, color: '#3366cc', components: ['VEVENT', 'VTODO'], readOnly: false, visible: true, order: 0, ...over });

const CALENDARS = [cal('home', 'Home'), cal('work', 'Work projects'), cal('hidden', 'Archive', { visible: false })];

function objects(events: [string, EventData][]): Record<string, Record<string, RawObject>> {
  const out: Record<string, Record<string, RawObject>> = {};
  events.forEach(([calendarId, data], i) => {
    const url = `local://${calendarId}/${i}.ics`;
    (out[calendarId] ??= {})[url] = { url, etag: '"1"', calendarId, data: createEventIcs(data) };
  });
  return out;
}

const search = (q: string, objs: ReturnType<typeof objects>, filters: SearchFilters = NO_FILTERS, limit?: number) =>
  searchEvents({ calendars: CALENDARS, objects: objs, self: new Map(), now: NOW, query: parseQuery(q, CALENDARS), filters, limit });

describe('folding and marking', () => {
  it('finds a match whatever its accents, and marks it as written', () => {
    expect(fold('São Paulo Café')).toBe('sao paulo cafe');
    expect(foldWithMap('Çé').map).toEqual([0, 1, 2]);
    expect(splitMatch('Trip to São Paulo', 'sao paulo')).toEqual({ before: 'Trip to ', match: 'São Paulo', after: '' });
    expect(splitMatch('Dentist', 'TIS')).toEqual({ before: 'Den', match: 'tis', after: 't' });
    // A decomposed accent goes with its letter.
    expect(splitMatch('Café Nero', 'cafe')).toEqual({ before: '', match: 'Café', after: ' Nero' });
    expect(splitMatch('Dentist', 'xyz')).toBeNull();
    expect(splitMatch('Dentist', '  ')).toBeNull();
  });
});

describe('the query', () => {
  it('reads in:, is:, before: and after:, and keeps the rest as words', () => {
    const q = parseQuery('dentist in:work is:event after:2019-01-01 before:2020', CALENDARS);
    expect(q).toEqual({ text: 'dentist', calendarIds: ['work'], kind: 'events', after: new Date(2019, 0, 1), before: new Date(2020, 0, 1) });
    expect(parseQuery('in:"work projects" x', CALENDARS).calendarIds).toEqual(['work']);
    expect(parseQuery('is:tasks', CALENDARS).kind).toBe('tasks');
    // A word that names nothing is searched for.
    expect(parseQuery('in:nowhere before:soon 10:30', CALENDARS)).toEqual({ text: 'in:nowhere before:soon 10:30' });
    expect(parseDay('2024-02-30')).toEqual(new Date(2024, 2, 1));
    expect(parseDay('x')).toBeUndefined();
  });

  it('turns the filters into a stretch of time', () => {
    const q = parseQuery('', CALENDARS);
    expect(filterRange({ kind: 'all', when: 'upcoming' }, q, NOW)).toEqual({ from: NOW });
    expect(filterRange({ kind: 'all', when: 'past' }, q, NOW)).toEqual({ to: NOW });
    expect(filterRange({ kind: 'all', when: 'year' }, q, NOW)).toEqual({ from: new Date(2025, 10, 9, 12), to: NOW });
    expect(filterRange({ kind: 'all', when: 'custom', from: '2019-03-01', to: '2019-03-31' }, q, NOW)).toEqual({ from: new Date(2019, 2, 1), to: new Date(2019, 3, 1) });
    // A typed word narrows a filter further.
    expect(filterRange({ kind: 'all', when: 'past' }, parseQuery('before:2020-01-01'), NOW)).toEqual({ to: new Date(2020, 0, 1) });
  });
});

describe('searching events', () => {
  it('finds an event from years ago, and one years ahead (no window)', () => {
    const objs = objects([
      ['home', event()],
      ['home', event({ title: 'Dentist again', start: new Date(2031, 0, 5, 9), end: new Date(2031, 0, 5, 10) })],
      ['home', event({ title: 'Something else' })],
    ]);
    const { events, more } = search('dentist', objs);
    expect(events.map((e) => e.title)).toEqual(['Dentist again', 'Dentist']);
    expect(more).toBe(false);
  });

  it('matches every word in any order, and looks at the place and notes', () => {
    const objs = objects([['home', event({ title: 'Checkup', location: 'Dr Smith, Main St', description: 'bring x-rays' })]]);
    expect(search('main smith', objs).events).toHaveLength(1);
    expect(search('x-rays', objs).events).toHaveLength(1);
    expect(search('smith jones', objs).events).toHaveLength(0);
  });

  it('keeps to the filters: kind, calendar (also a hidden one), in:, and time', () => {
    const objs = objects([
      ['home', event()],
      ['work', event({ start: new Date(2026, 11, 1, 9), end: new Date(2026, 11, 1, 10) })],
      ['hidden', event({ start: new Date(2024, 0, 1, 9), end: new Date(2024, 0, 1, 10) })],
    ]);
    expect(search('dentist', objs).events.map((e) => e.calendarId)).toEqual(['work', 'home']);
    expect(search('dentist', objs, { kind: 'tasks', when: 'any' }).events).toEqual([]);
    expect(search('dentist', objs, { kind: 'all', when: 'any', calendarId: 'hidden' }).events.map((e) => e.calendarId)).toEqual(['hidden']);
    expect(search('dentist in:home', objs).events.map((e) => e.calendarId)).toEqual(['home']);
    expect(search('dentist', objs, { kind: 'all', when: 'upcoming' }).events.map((e) => e.calendarId)).toEqual(['work']);
    expect(search('dentist', objs, { kind: 'all', when: 'custom', from: '2019-01-01', to: '2019-12-31' }).events.map((e) => e.calendarId)).toEqual(['home']);
    expect(search('dentist before:2019-03-01', objs).events).toEqual([]);
  });

  it('reads the title, place and notes, and not what a file calls them', () => {
    const objs = objects([['home', event({ uid: 'zebra-1', title: 'Choir', location: 'Hall', description: 'bring water' })]]);
    const text = foldedData('home|x', Object.values(objs.home)[0].data);
    expect(['choir', 'hall', 'bring water'].every((w) => text.includes(w))).toBe(true);
    expect(['zebra', 'berlin', 'description', 'vevent'].some((w) => text.includes(w))).toBe(false);
  });

  it('says when there are more than it shows', () => {
    const objs = objects(Array.from({ length: 5 }, (_, i) => ['home', event({ start: new Date(2019, 2, 14 + i, 9), end: new Date(2019, 2, 14 + i, 10) })] as [string, EventData]));
    const { events, more } = search('dentist', objs, NO_FILTERS, 3);
    expect(events).toHaveLength(3);
    expect(more).toBe(true);
  });

  describe('a repeating event', () => {
    const series = (over: Partial<EventData>) => parseObject({ url: 'local://home/s.ics', etag: '"1"', calendarId: 'home', data: createEventIcs(event({ title: 'Choir', ...over })) })!;

    it('shows its next date', () => {
      const o = series({ start: new Date(2020, 0, 6, 19), end: new Date(2020, 0, 6, 20), rrule: { freq: 'WEEKLY', interval: 1 } });
      const occ = matchingOccurrence(o, 'choir', NOW)!;
      expect(occ.start >= NOW).toBe(true);
      expect(occ.start.getTime() - NOW.getTime()).toBeLessThan(7 * 86400000);
    });

    it('shows one that is on now, or ends this very moment, before the next', () => {
      for (const end of [new Date(2020, 0, 6, 12), new Date(2020, 0, 6, 13)]) {
        const o = series({ start: new Date(2020, 0, 6, 11), end, rrule: { freq: 'WEEKLY', interval: 1 } });
        expect(matchingOccurrence(o, 'choir', NOW)!.start).toEqual(new Date(2026, 10, 9, 11));
      }
    });

    it('shows the next date even when that is years away', () => {
      const o = series({ start: new Date(2020, 0, 6, 19), end: new Date(2020, 0, 6, 20), rrule: { freq: 'YEARLY', interval: 4 } });
      expect(matchingOccurrence(o, 'choir', NOW)!.start).toEqual(new Date(2028, 0, 6, 19));
    });

    it('shows its last date once it ended, and the first of one that ended long ago', () => {
      const ended = series({ start: new Date(2025, 0, 6, 19), end: new Date(2025, 0, 6, 20), rrule: { freq: 'WEEKLY', interval: 1, until: new Date(2025, 5, 30) } });
      expect(matchingOccurrence(ended, 'choir', NOW)!.start).toEqual(new Date(2025, 5, 30, 19));
      const old = series({ start: new Date(2015, 0, 5, 19), end: new Date(2015, 0, 5, 20), rrule: { freq: 'WEEKLY', interval: 1, count: 10 } });
      expect(matchingOccurrence(old, 'choir', NOW)!.start).toEqual(new Date(2015, 2, 9, 19));
    });

    it('shows a date within the filters', () => {
      const o = series({ start: new Date(2020, 0, 6, 19), end: new Date(2020, 0, 6, 20), rrule: { freq: 'WEEKLY', interval: 1 } });
      const occ = matchingOccurrence(o, 'choir', NOW, undefined, new Date(2021, 0, 1), new Date(2021, 1, 1))!;
      expect(occ.start).toEqual(new Date(2021, 0, 25, 19));
      expect(matchingOccurrence(o, 'choir', NOW, undefined, new Date(2010, 0, 1), new Date(2011, 0, 1))).toBeUndefined();
    });
  });
});

it('finds words that a long line is broken in, and escaped punctuation (audit 2026-12-21)', () => {
  const description = `${'Notes about the trip and '.repeat(2)}accommodation in Reykjavik; bring boots, gloves and the waterproof jacket`;
  const objs = objects([['home', event({ title: 'Trip', description, start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) })]]);
  expect(Object.values(objs.home)[0].data).toMatch(/\r\n /);
  const found = (text: string) => searchEvents({ calendars: CALENDARS, objects: objs, self: new Map(), now: NOW, query: parseQuery(text), filters: NO_FILTERS }).events.length;
  for (const word of `${description} boots, reykjavik;`.split(' ')) expect([word, found(word.length < 2 ? 'trip' : word)]).toEqual([word, 1]);
});

describe('searching tasks', () => {
  const task = (title: string, calendarId: string, due?: Date): Task => ({ ...emptyTask({ title, due, dueAllDay: true }), objectUrl: `local://${calendarId}/${title}.ics`, calendarId, etag: '"1"', isRecurring: false });
  const tasks = [task('Pay rent', 'home', new Date(2026, 11, 1)), task('Pay taxes', 'work', new Date(2019, 3, 15)), task('Pay back Ola', 'home')];

  it('finds tasks by their words, in the list chosen, due within the stretch of time', () => {
    const q = parseQuery('pay', CALENDARS);
    expect(searchTasks(tasks, CALENDARS, q, NO_FILTERS, NOW).map((x) => x.title)).toEqual(['Pay rent', 'Pay taxes', 'Pay back Ola']);
    expect(searchTasks(tasks, CALENDARS, q, { kind: 'all', when: 'any', calendarId: 'work' }, NOW).map((x) => x.title)).toEqual(['Pay taxes']);
    expect(searchTasks(tasks, CALENDARS, q, { kind: 'all', when: 'past' }, NOW).map((x) => x.title)).toEqual(['Pay taxes']);
    expect(searchTasks(tasks, CALENDARS, q, { kind: 'events', when: 'any' }, NOW)).toEqual([]);
    expect(searchTasks(tasks, CALENDARS, parseQuery('pay in:home'), NO_FILTERS, NOW)).toEqual([]);
    expect(searchTasks(tasks, CALENDARS, parseQuery('pay in:home', CALENDARS), NO_FILTERS, NOW).map((x) => x.title)).toEqual(['Pay rent', 'Pay back Ola']);
  });

  it('looks in a hidden list only when it is chosen', () => {
    const all = [...tasks, task('Pay the old bill', 'hidden')];
    const found = (q: string, filters: SearchFilters = NO_FILTERS) => searchTasks(all, CALENDARS, parseQuery(q, CALENDARS), filters, NOW).map((x) => x.title);
    expect(found('old')).toEqual([]);
    expect(found('old', { kind: 'all', when: 'any', calendarId: 'hidden' })).toEqual(['Pay the old bill']);
    expect(found('old in:archive')).toEqual(['Pay the old bill']);
  });

  it('counts a task due today as not over yet', () => {
    const today = [task('Pay today', 'home', new Date(2026, 10, 9))];
    const found = (when: 'upcoming' | 'past') => searchTasks(today, CALENDARS, parseQuery('pay'), { kind: 'all', when }, NOW).length;
    expect([found('upcoming'), found('past')]).toEqual([1, 0]);
  });

  it('lists what a filter leaves when no words are given', () => {
    const q = (text: string) => parseQuery(text, CALENDARS);
    expect(searchTasks(tasks, CALENDARS, q('is:task'), NO_FILTERS, NOW)).toHaveLength(3);
    expect(searchTasks(tasks, CALENDARS, q(''), { kind: 'all', when: 'past' }, NOW).map((x) => x.title)).toEqual(['Pay taxes']);
    expect([searchable(q(''), NO_FILTERS), searchable(q('p'), NO_FILTERS), searchable(q('p in:work'), NO_FILTERS), searchable(q('in:work'), NO_FILTERS), searchable(q(''), { kind: 'all', when: 'custom' })]).toEqual([false, false, false, true, false]);
    const objs = objects([['home', event()], ['work', event({ title: 'Review' })]]);
    expect(search('in:work', objs).events).toHaveLength(1);
    expect(search('', objs).events).toEqual([]);
  });
});

describe('searching by tags', () => {
  const task = (title: string, calendarId: string, categories: string[], due?: Date): Task => ({
    ...emptyTask({ title, due, dueAllDay: true, categories }),
    objectUrl: `local://${calendarId}/${title}.ics`,
    calendarId,
    etag: '"1"',
    isRecurring: false,
  });

  it('parses single, quoted, and multiple tag: tokens alongside other filters and words', () => {
    const q = parseQuery('trip tag:Work tag:"Two Words" in:work is:event after:2025-01-01', CALENDARS);
    expect(q).toEqual({
      text: 'trip',
      tags: ['work', 'two words'],
      calendarIds: ['work'],
      kind: 'events',
      after: new Date(2025, 0, 1),
    });
    expect(parseQuery('tag: tag:""', CALENDARS)).toEqual({ text: 'tag: tag:""' });
    expect(searchable(parseQuery('tag:work'), NO_FILTERS)).toBe(true);
    expect(searchable(parseQuery('tag:w'), NO_FILTERS)).toBe(true);
    expect(searchable(parseQuery('x tag:work'), NO_FILTERS)).toBe(false);
  });

  it('matches exact tags (ignoring case and accents) when known, else tags beginning with it', () => {
    const objs = objects([
      ['home', event({ title: 'Sprint', categories: ['Work'] })],
      ['home', event({ title: 'Carpentry', categories: ['Workshop'] })],
      ['home', event({ title: 'Coffee', categories: ['Café'] })],
      ['home', event({ title: 'Lunch', categories: ['Cafeteria'] })],
      ['home', event({ title: 'Review', categories: ['Two Words', 'Work'] })],
    ]);
    // 'work' is a known tag: only exact matches, not 'Workshop'.
    expect(search('tag:work', objs).events.map((e) => e.title)).toEqual(['Sprint', 'Review']);
    // 'wor' is not a known tag: falls back to tags starting with 'wor'.
    expect(search('tag:wor', objs).events.map((e) => e.title)).toEqual(['Sprint', 'Carpentry', 'Review']);
    // 'shop' does not begin 'Workshop'.
    expect(search('tag:shop', objs).events).toEqual([]);
    // Accent-insensitive exact match vs prefix match.
    expect(search('tag:cafe', objs).events.map((e) => e.title)).toEqual(['Coffee']);
    expect(search('tag:caf', objs).events.map((e) => e.title)).toEqual(['Coffee', 'Lunch']);
    // Quoted multi-word tag and multiple tag: tokens (all must match).
    expect(search('tag:"two words"', objs).events.map((e) => e.title)).toEqual(['Review']);
    expect(search('tag:work tag:"two words"', objs).events.map((e) => e.title)).toEqual(['Review']);
    expect(search('tag:work tag:cafe', objs).events).toEqual([]);
  });

  it('combines tag: with in:, is:, before:, after: and words, and finds items by plain words matching tags', () => {
    const objs = objects([
      ['home', event({ title: 'Flight', categories: ['travel', 'urgent'], start: new Date(2026, 11, 1, 9), end: new Date(2026, 11, 1, 11) })],
      ['work', event({ title: 'Hotel', categories: ['travel'], start: new Date(2020, 5, 1, 9), end: new Date(2020, 5, 1, 10) })],
    ]);
    // Plain word finds items by their tags too.
    expect(search('travel', objs).events.map((e) => e.title)).toEqual(['Flight', 'Hotel']);
    // Combined filters.
    expect(search('flight tag:travel in:home is:event after:2026-01-01', objs).events.map((e) => e.title)).toEqual(['Flight']);
    expect(search('tag:travel before:2021-01-01', objs).events.map((e) => e.title)).toEqual(['Hotel']);

    const tasks = [
      task('Pack bags', 'home', ['Travel', 'Urgent'], new Date(2026, 11, 2)),
      task('Book train', 'work', ['Travel-plans'], new Date(2020, 5, 2)),
      task('Read book', 'home', ['Two Words']),
    ];
    expect(searchTasks(tasks, CALENDARS, parseQuery('travel', CALENDARS), NO_FILTERS, NOW).map((x) => x.title)).toEqual(['Pack bags', 'Book train']);
    expect(searchTasks(tasks, CALENDARS, parseQuery('tag:travel', CALENDARS), NO_FILTERS, NOW).map((x) => x.title)).toEqual(['Pack bags']);
    expect(searchTasks(tasks, CALENDARS, parseQuery('tag:trav', CALENDARS), NO_FILTERS, NOW).map((x) => x.title)).toEqual(['Pack bags', 'Book train']);
    expect(searchTasks(tasks, CALENDARS, parseQuery('tag:travel tag:urgent', CALENDARS), NO_FILTERS, NOW).map((x) => x.title)).toEqual(['Pack bags']);
    expect(searchTasks(tasks, CALENDARS, parseQuery('tag:"two words"', CALENDARS), NO_FILTERS, NOW).map((x) => x.title)).toEqual(['Read book']);
    expect(searchTasks(tasks, CALENDARS, parseQuery('tag:trav in:work is:task before:2021-01-01', CALENDARS), NO_FILTERS, NOW).map((x) => x.title)).toEqual(['Book train']);
  });

  it('keeps foldedData cheap without losing parameterized/folded/escaped tags, and clearSearchCache clears tag cache too', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:u-param',
      'DTSTART:20261110T090000Z',
      'DTEND:20261110T100000Z',
      'SUMMARY:Check-in',
      'CATEGORIES;LANGUAGE=en:tra',
      ' vel,a\\, b',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const objs: Record<string, Record<string, RawObject>> = { home: { 'local://home/p.ics': { url: 'local://home/p.ics', etag: '"1"', calendarId: 'home', data: ics } } };
    const text = foldedData('home|local://home/p.ics', ics);
    expect(text).toContain('travel');
    expect(text).toContain('a, b');
    expect(text).not.toContain('categories');
    expect(text).not.toContain('language');
    expect(search('tag:travel', objs).events.map((e) => e.title)).toEqual(['Check-in']);
    expect(search('travel', objs).events.map((e) => e.title)).toEqual(['Check-in']);

    const cached = objectCategories('home|local://home/p.ics', ics);
    expect(objectCategories('home|local://home/p.ics', ics)).toBe(cached);
    clearSearchCache();
    expect(objectCategories('home|local://home/p.ics', ics)).not.toBe(cached);
  });
});
