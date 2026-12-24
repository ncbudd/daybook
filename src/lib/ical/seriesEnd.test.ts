// A series that ends on a day (UNTIL) and is moved to another time of day: it ends on the same day as before. The
// tests run on Europe/Berlin clocks.
import { expect, it } from 'vitest';
import { deleteEvent, eventDataFor, expandEvent, updateEvent, type WriteOp } from './events';
import { parseObject, type ParsedObject } from './parse';
import type { EditScope, EventData } from './types';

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
