import { afterEach, describe, expect, it } from 'vitest';
import type { RawObject } from '@/lib/ical/parse';
import { parseQuery } from '@/lib/searchIndex';
import { addTags, clearTagsCache, existingTags, knownFoldedTags, MAX_TAG_LENGTH, MAX_TAGS, objectCategories, readRawCategories, suggestTags, tagSearchToken } from './tags';

const raw = (calendarId: string, url: string, lines: string[]): RawObject => ({
  calendarId,
  url,
  etag: '"1"',
  data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:u1', ...lines, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'),
});

afterEach(() => clearTagsCache());

describe('readRawCategories', () => {
  it('reads single, multiple, and multi-line CATEGORIES values', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'CATEGORIES:work, urgent , ',
      'CATEGORIES:travel',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    expect(readRawCategories(ics)).toEqual(['work', 'urgent', 'travel']);
  });

  it('unfolds lines folded with space or tab, even inside a tag name', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'CATEGORIES:proj',
      ' ect alpha,\tplan',
      '\tning',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    expect(readRawCategories(ics)).toEqual(['project alpha', 'planning']);
  });

  it('handles property parameters including quoted colons', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VTODO',
      'CATEGORIES;LANGUAGE=en:Work,Health',
      'CATEGORIES;X-REF="urn:tag:list":Errands',
      'END:VTODO',
      'END:VCALENDAR',
    ].join('\r\n');
    expect(readRawCategories(ics)).toEqual(['Work', 'Health', 'Errands']);
  });

  it('unescapes commas, semicolons and backslashes without mis-splitting escaped commas', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'CATEGORIES:a\\, b,c\\;d,path\\\\,after',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    expect(readRawCategories(ics)).toEqual(['a, b', 'c;d', 'path\\', 'after']);
  });
});

describe('objectCategories cache', () => {
  it('caches per object key while data is unchanged, updates on change, and clears on reset', () => {
    const ics1 = raw('cal', '1.ics', ['CATEGORIES:work']).data;
    const ics2 = raw('cal', '1.ics', ['CATEGORIES:work,home']).data;
    const first = objectCategories('cal|1.ics', ics1);
    expect(first).toEqual(['work']);
    expect(objectCategories('cal|1.ics', ics1)).toBe(first);
    const updated = objectCategories('cal|1.ics', ics2);
    expect(updated).toEqual(['work', 'home']);
    expect(updated).not.toBe(first);
    clearTagsCache();
    const afterClear = objectCategories('cal|1.ics', ics2);
    expect(afterClear).toEqual(['work', 'home']);
    expect(afterClear).not.toBe(updated);
  });
});

describe('existingTags and knownFoldedTags', () => {
  it('ranks tags by usage across events and tasks and uses the most common spelling', () => {
    const objects: Record<string, Record<string, RawObject>> = {
      cal1: {
        'a.ics': raw('cal1', 'a.ics', ['CATEGORIES:work,travel']),
        'b.ics': raw('cal1', 'b.ics', ['CATEGORIES:Work,home']),
        'c.ics': raw('cal1', 'c.ics', ['CATEGORIES:Work']),
      },
      tasks1: {
        't.ics': {
          calendarId: 'tasks1',
          url: 't.ics',
          etag: '"1"',
          data: ['BEGIN:VCALENDAR', 'BEGIN:VTODO', 'UID:t1', 'CATEGORIES:travel,Café', 'END:VTODO', 'END:VCALENDAR'].join('\r\n'),
        },
      },
    };
    expect(existingTags(objects)).toEqual(['Work', 'travel', 'Café', 'home']);
    expect([...knownFoldedTags(objects)].sort()).toEqual(['cafe', 'home', 'travel', 'work']);
  });

  it('counts each tag once per object when a recurring override repeats it', () => {
    const series: RawObject = {
      calendarId: 'cal1',
      url: 'series.ics',
      etag: '"1"',
      data: [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:s1',
        'CATEGORIES:series',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:s1',
        'RECURRENCE-ID:20261110T090000Z',
        'CATEGORIES:series',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:s1',
        'RECURRENCE-ID:20261117T090000Z',
        'CATEGORIES:series',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n'),
    };
    const objects: Record<string, Record<string, RawObject>> = {
      cal1: {
        'series.ics': series,
        'a.ics': raw('cal1', 'a.ics', ['CATEGORIES:home']),
        'b.ics': raw('cal1', 'b.ics', ['CATEGORIES:home']),
      },
    };
    expect(existingTags(objects)).toEqual(['home', 'series']);
  });
});

describe('suggestTags', () => {
  it('offers up to 6 tags: prefix matches first, then contains, ignoring case and accents, excluding chosen', () => {
    const known = ['Café', 'Work', 'Workshop', 'Teamwork', 'Homework', 'Woodwork', 'Working', 'Wording', 'Network', 'Cafeteria'];
    expect(suggestTags('wor', known, ['work'])).toEqual(['Workshop', 'Working', 'Wording', 'Teamwork', 'Homework', 'Woodwork']);
    expect(suggestTags('cafe', known, [])).toEqual(['Café', 'Cafeteria']);
    expect(suggestTags('  ', known, [])).toEqual([]);
    const twenty = Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`);
    expect(suggestTags('wor', known, twenty)).toEqual([]);
  });
});

describe('addTags and tagSearchToken', () => {
  it('trims, splits on comma, deduplicates ignoring case, and caps newly added tags while keeping existing ones untouched', () => {
    expect(addTags(['Work'], '  work , travel , TRAVEL , home  ')).toEqual({ tags: ['Work', 'travel', 'home'], changed: true });
    const tooLong = 'x'.repeat(MAX_TAG_LENGTH + 15);
    expect(addTags([], tooLong).tags[0]).toHaveLength(MAX_TAG_LENGTH);
    // Existing tags beyond the limits are kept untouched.
    const existingLong = 'y'.repeat(MAX_TAG_LENGTH + 20);
    const added = addTags([existingLong], 'short');
    expect(added.tags).toEqual([existingLong, 'short']);
    const existingMany = Array.from({ length: MAX_TAGS + 3 }, (_, i) => `old-${i}`);
    expect(addTags(existingMany, 'extra')).toEqual({ tags: existingMany, changed: false });
  });

  it('formats single-word and multi-word tags for search', () => {
    expect(tagSearchToken('work')).toBe('tag:work');
    expect(tagSearchToken('two words')).toBe('tag:"two words"');
    // Whatever the tag, its token finds it again.
    for (const tag of ['work', 'two words', '24" monitor', '"VIP"', 'a\\b', 'back\\ slash', 'ends with \\ "', 'ends in \\']) expect(parseQuery(tagSearchToken(tag)), tag).toEqual({ text: '', tags: [tag.toLowerCase()] });
  });
});
