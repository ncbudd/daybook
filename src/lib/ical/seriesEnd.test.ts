// A series that ends on a day (UNTIL) and is moved to another time of day: it ends on the same day as before. The
// tests run on Europe/Berlin clocks.
import { afterEach, describe, expect, it } from 'vitest';
import { deleteEvent, eventDataFor, expandEvent, updateEvent, type WriteOp } from './events';
import { parseObject, type ParsedObject } from './parse';
import type { EditScope, EventData } from './types';

const TZ = process.env.TZ;
afterEach(() => {
  process.env.TZ = TZ;
});

let n = 0;
const parse = (data: string): ParsedObject => parseObject({ url: `https://x.test/cal/e${n++}.ics`, etag: '"1"', calendarId: 'cal', data })!;
const series = (rule: string, zone = ';TZID=Europe/Berlin', hour = '09') =>
  parse(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:test', 'BEGIN:VEVENT', 'UID:u', 'SUMMARY:Swimming', `DTSTART${zone}:20260105T${hour}0000`, `DTEND${zone}:20260105T${hour}3000`, `RRULE:${rule}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
const Q1: [Date, Date] = [new Date(2026, 0, 1), new Date(2026, 3, 1)];
const times = (o: ParsedObject) => expandEvent(o, ...Q1).map((x) => `${x.start.getMonth() + 1}/${x.start.getDate()} ${x.start.getHours()}`);

/** The series left by moving the instance `index` by `hours`, and changing what `more` says. */
function move(o: ParsedObject, index: number, hours: number, scope: EditScope, more: Partial<EventData> = {}): ParsedObject[] {
  const occ = expandEvent(o, ...Q1)[index];
  const later = (d: Date) => new Date(d.getTime() + hours * 3600_000);
  return updateEvent(o, occ, { ...eventDataFor(o, occ), start: later(occ.start), end: later(occ.end), ...more }, scope).map((op) => parse((op as WriteOp & { data: string }).data));
}

it.each([
  ['a rule the editor shows', 'FREQ=WEEKLY;UNTIL=20260119T080000Z', ''],
  ['a rule it only describes', 'FREQ=WEEKLY;BYDAY=MO;BYSETPOS=1;UNTIL=20260119T080000Z', ''],
  ['a series without a zone', 'FREQ=WEEKLY;UNTIL=20260119T090000', 'floating'],
])('%s, ending at its last start as other apps write it, keeps its last date at a later time', (_, rule, zone) => {
  const obj = zone ? series(rule, '') : series(rule);
  expect(times(obj)).toEqual(['1/5 9', '1/12 9', '1/19 9']);
  expect(move(obj, 0, 2, 'all').map(times)).toEqual([['1/5 11', '1/12 11', '1/19 11']]);
  expect(move(obj, 1, 2, 'future').map(times)).toEqual([['1/5 9'], ['1/12 11', '1/19 11']]);
});

it('a series cut by "this and following" gets no date back at an earlier time', () => {
  const [old, fresh] = move(series('FREQ=WEEKLY;COUNT=4'), 2, 0, 'future', { title: 'Diving' });
  expect([old, fresh].map(times)).toEqual([['1/5 9', '1/12 9'], ['1/19 9', '1/26 9']]);
  expect(move(old, 0, -1, 'all').map(times)).toEqual([['1/5 8', '1/12 8']]);
});

it('its end stays as written while its time of day stays', () => {
  const obj = series('FREQ=WEEKLY;UNTIL=20260119T080000Z');
  expect(move(obj, 0, 0, 'all', { title: 'Diving' })[0].data).toContain('RRULE:FREQ=WEEKLY;UNTIL=20260119T080000Z');
});

it('the day it ends on is one of its own zone, not of this device', () => {
  // Mondays and Wednesdays 14:00 in Honolulu, 1:00 of the next day here; two hours earlier is the day before here.
  const obj = series('FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260114T120000Z', ';TZID=Pacific/Honolulu', '14');
  expect(times(obj)).toEqual(['1/6 1', '1/8 1', '1/13 1']);
  expect(move(obj, 0, -2, 'all').map(times)).toEqual([['1/5 23', '1/7 23', '1/12 23']]);
});

it('an end written as a day only is that whole day, before and after an edit', () => {
  const obj = series('FREQ=WEEKLY;UNTIL=20260119');
  expect(times(obj)).toEqual(['1/5 9', '1/12 9', '1/19 9']);
  expect(eventDataFor(obj, expandEvent(obj, ...Q1)[0]).rrule?.until?.toDateString()).toBe('Mon Jan 19 2026');
  const [renamed] = move(obj, 0, 0, 'all', { title: 'Diving' });
  expect(times(renamed)).toEqual(['1/5 9', '1/12 9', '1/19 9']);
  expect(renamed.data).toContain('UNTIL=20260119T225959Z');
  const [cut] = deleteEvent(obj, expandEvent(obj, ...Q1)[2], 'future');
  expect(times(parse((cut as WriteOp & { data: string }).data))).toEqual(['1/5 9', '1/12 9']);
});

describe('a series given another zone, another time or both keeps all its dates', () => {
  const NY = 'America/New_York';
  const TOKYO = 'Asia/Tokyo';
  const LONDON = 'Europe/London';
  const ALL_DAY = 'all day';
  // The device; the zone and the hour of a series from 5 January; its rule; the hours its start is moved by here and the
  // zone it is given; how many dates it has, and its first and last after that, as seen here.
  it.each([
    [NY, NY, '20', 'DAILY;UNTIL=20260117T045959Z', -5, LONDON, 12, '1/5 15', '1/16 15'],
    [NY, NY, '20', 'DAILY;UNTIL=20260117T045959Z', -14, TOKYO, 12, '1/5 6', '1/16 6'],
    [NY, TOKYO, '01', 'WEEKLY;UNTIL=20260201T160000Z', 14, NY, 5, '1/5 1', '2/2 1'],
    [NY, TOKYO, '09', 'DAILY;UNTIL=20260116T000000Z', 14, NY, 12, '1/5 9', '1/16 9'],
    [NY, ALL_DAY, '', 'DAILY;UNTIL=20260116', 20, LONDON, 12, '1/5 20', '1/16 20'],
    [NY, ALL_DAY, '', 'WEEKLY;UNTIL=20260202', 20, TOKYO, 5, '1/5 20', '2/2 20'],
    [NY, TOKYO, '01', 'DAILY;UNTIL=20260115T160000Z', -8, TOKYO, 12, '1/4 3', '1/15 3'],
    [NY, TOKYO, '20', 'MONTHLY;UNTIL=20260305T110000Z', 13, TOKYO, 3, '1/5 19', '3/5 19'],
    [NY, LONDON, '01', 'WEEKLY;BYDAY=MO;BYSETPOS=1;UNTIL=20260202T010000Z', -8, LONDON, 5, '1/5 12', '2/2 12'],
    [TOKYO, TOKYO, '20', 'DAILY;UNTIL=20260116T145959Z', 9, LONDON, 12, '1/6 5', '1/17 5'],
    [TOKYO, TOKYO, '20', 'DAILY;UNTIL=20260116T145959Z', 14, NY, 12, '1/6 10', '1/17 10'],
    [TOKYO, NY, '01', 'WEEKLY;UNTIL=20260202T060000Z', -14, TOKYO, 5, '1/5 1', '2/2 1'],
    [TOKYO, ALL_DAY, '', 'DAILY;UNTIL=20260116', 9, NY, 12, '1/5 9', '1/16 9'],
    [TOKYO, NY, '01', 'DAILY;UNTIL=20260116T060000Z', -8, NY, 12, '1/5 7', '1/16 7'],
    [TOKYO, NY, '09', 'MONTHLY;UNTIL=20260305T140000Z', -15, NY, 3, '1/5 8', '3/5 8'],
  ])('in %s: %s %s, %s, by %i hours to %s', (device, zone, hour, rule, hours, timezone, count, first, last) => {
    process.env.TZ = device;
    const allDay = zone === ALL_DAY;
    const obj = allDay
      ? parse(series(`FREQ=${rule}`).data.replace(/;TZID=Europe\/Berlin:(\d{8})T\d{6}/g, (_, day) => `;VALUE=DATE:${day}`).replace('DTEND;VALUE=DATE:20260105', 'DTEND;VALUE=DATE:20260106'))
      : series(`FREQ=${rule}`, `;TZID=${zone}`, hour);
    expect(times(obj)).toHaveLength(count);
    const [moved] = move(obj, 0, hours, 'all', { allDay: false, timezone }).map(times);
    expect([moved.length, moved[0], moved.at(-1)]).toEqual([count, first, last]);
    const [old, fresh] = move(obj, 1, hours, 'future', { allDay: false, timezone }).map(times);
    expect([old.length, fresh.length, fresh.at(-1)]).toEqual([1, count - 1, last]);
  });

  it('but ends on the day it did when its start is moved to another day', () => {
    process.env.TZ = NY;
    const obj = series('FREQ=DAILY;UNTIL=20260116T000000Z', ';TZID=Asia/Tokyo');
    expect(times(obj).at(-1)).toBe('1/15 19');
    const [moved] = move(obj, 0, 24, 'all').map(times);
    expect([moved.length, moved[0], moved.at(-1)]).toEqual([11, '1/5 19', '1/15 19']);
  });
});
