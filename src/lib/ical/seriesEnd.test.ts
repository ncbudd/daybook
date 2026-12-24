// A series that ends on a day (UNTIL) and is moved to another time of day: it ends on the same day as before. The
// tests run on Europe/Berlin clocks.
import { expect, it } from 'vitest';
import { eventDataFor, expandEvent, updateEvent, type WriteOp } from './events';
import { parseObject, type ParsedObject } from './parse';
import type { EditScope, EventData } from './types';

let n = 0;
const parse = (data: string): ParsedObject => parseObject({ url: `https://x.test/cal/e${n++}.ics`, etag: '"1"', calendarId: 'cal', data })!;
const series = (rule: string, zone = ';TZID=Europe/Berlin') =>
  parse(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:test', 'BEGIN:VEVENT', 'UID:u', 'SUMMARY:Swimming', `DTSTART${zone}:20260105T090000`, `DTEND${zone}:20260105T100000`, `RRULE:${rule}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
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
