import { describe, expect, it } from 'vitest';
import { createEventIcs, eventDataFor, expandEvent, updateEvent } from './events';
import { parseObject, type RawObject } from './parse';
import type { EventData } from './types';

// Items saved by earlier versions carry X-PATRYKPRO-* (the names the app was
// forked with). They must read as before, and be rewritten with the new name
// only.

const raw = (data: string): RawObject => ({ url: 'https://x.test/cal/p.ics', etag: '"1"', calendarId: 'cal', data: data.replace(/\r?\n/g, '\r\n') });
const parse = (data: string) => parseObject(raw(data))!;

const item = (props: string) => `BEGIN:VCALENDAR
VERSION:2.0
PRODID:test
BEGIN:VEVENT
UID:legacy-1
DTSTAMP:20260101T000000Z
DTSTART:20260612T100000
DTEND:20260612T110000
SUMMARY:Surprise
${props}
END:VEVENT
END:VCALENDAR`;

const OLD = `X-PATRYKPRO-HIDDEN:TRUE
X-PATRYKPRO-SINCE;VALUE=DATE:19900512
X-PATRYKPRO-PERSISTENT:TRUE
X-PATRYKPRO-TRAVEL:25`;

const NEW = `X-DAYBOOK-HIDDEN:TRUE
X-DAYBOOK-SINCE;VALUE=DATE:19900512
X-DAYBOOK-PERSISTENT:TRUE
X-DAYBOOK-TRAVEL:25`;

const first = (obj: ReturnType<typeof parse>) => {
  const occ = expandEvent(obj, new Date(2026, 5, 1), new Date(2026, 6, 1))[0];
  return { occ, data: eventDataFor(obj, occ) };
};

const check = (d: EventData) => {
  expect(d.hidden).toBe(true);
  expect(d.since).toEqual(new Date(1990, 4, 12));
  expect(d.persistent).toBe(true);
  expect(d.travel).toBe(25);
};

describe('X-DAYBOOK-* properties and the names they replaced', () => {
  it('reads an item that carries the old names', () => {
    check(first(parse(item(OLD))).data);
  });

  it('reads an item that carries the new names', () => {
    check(first(parse(item(NEW))).data);
  });

  it('lets the new name win when an item carries both', () => {
    const both = item(`X-PATRYKPRO-HIDDEN:TRUE\nX-DAYBOOK-HIDDEN:FALSE\nX-PATRYKPRO-TRAVEL:25\nX-DAYBOOK-TRAVEL:40`);
    const { data } = first(parse(both));
    expect(data.hidden).toBe(false);
    expect(data.travel).toBe(40);
  });

  it('writes the new names and drops the old ones when an old item is edited', () => {
    const obj = parse(item(OLD));
    const { occ, data } = first(obj);
    const [op] = updateEvent(obj, occ, { ...data, title: 'Edited' }, 'all');
    const out = (op as { data: string }).data;
    expect(out).not.toMatch(/PATRYKPRO/i);
    expect(out.match(/X-DAYBOOK-HIDDEN:TRUE/g)).toHaveLength(1);
    expect(out.match(/X-DAYBOOK-SINCE;VALUE=DATE:19900512/g)).toHaveLength(1);
    expect(out.match(/X-DAYBOOK-PERSISTENT:TRUE/g)).toHaveLength(1);
    expect(out.match(/X-DAYBOOK-TRAVEL:25/g)).toHaveLength(1);
  });

  it('drops an old property that is switched off, and does not bring it back', () => {
    const obj = parse(item(OLD));
    const { occ, data } = first(obj);
    const [op] = updateEvent(obj, occ, { ...data, hidden: false, since: undefined, persistent: false, travel: undefined }, 'all');
    const out = (op as { data: string }).data;
    expect(out).not.toMatch(/PATRYKPRO|X-DAYBOOK/i);
  });

  it('round-trips an item with the new names, and writes new ones on creation', () => {
    const obj = parse(item(NEW));
    const { occ, data } = first(obj);
    const [op] = updateEvent(obj, occ, { ...data, title: 'Edited' }, 'all');
    const out = (op as { data: string }).data;
    expect(out).not.toMatch(/PATRYKPRO/i);
    for (const line of ['X-DAYBOOK-HIDDEN:TRUE', 'X-DAYBOOK-PERSISTENT:TRUE', 'X-DAYBOOK-TRAVEL:25']) expect(out.match(new RegExp(line, 'g'))).toHaveLength(1);

    const created = createEventIcs({ ...data, uid: 'n1' });
    expect(created).toContain('X-DAYBOOK-HIDDEN:TRUE');
    expect(created).not.toMatch(/PATRYKPRO/i);
  });
});
