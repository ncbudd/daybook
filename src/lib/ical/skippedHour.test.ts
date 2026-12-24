// The night the clocks go forward: a time in the hour they skip (RFC 5545, 3.3.5).
import ICAL from 'ical.js';
import { afterEach, describe, expect, it } from 'vitest';
import { eventDataFor, expandEvent, updateEvent, type WriteOp } from './events';
import { parseObject, type ParsedObject } from './parse';
import { ensureTimezone, skippedSeconds } from './timezone';
import type { EditScope, EventData } from './types';

const TZ = process.env.TZ;
afterEach(() => {
  process.env.TZ = TZ;
});

let n = 0;
const parse = (data: string): ParsedObject => parseObject({ url: `https://x.test/cal/s${n++}.ics`, etag: '"1"', calendarId: 'cal', data })!;
const event = (...lines: string[]) =>
  parse(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:test', 'BEGIN:VEVENT', 'UID:u', 'DTSTAMP:20260101T000000Z', 'SUMMARY:Backup', ...lines, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
const inZone = (d: Date, zone: string) => d.toLocaleString('sv-SE', { timeZone: zone, hour12: false }).slice(5, 16);
const list = (o: ParsedObject, zone = 'Europe/Berlin') =>
  expandEvent(o, new Date('2027-03-01T00:00:00Z'), new Date('2027-05-01T00:00:00Z')).map((x) => `${inZone(x.start, zone)}-${inZone(x.end, zone).slice(6)}`);
function edit(o: ParsedObject, index: number, change: Partial<EventData>, scope: EditScope): ParsedObject[] {
  const occ = expandEvent(o, new Date('2027-03-01T00:00:00Z'), new Date('2027-05-01T00:00:00Z'))[index];
  return updateEvent(o, occ, { ...eventDataFor(o, occ), ...change }, scope).map((op) => parse((op as WriteOp & { data: string }).data));
}

/** Nightly at 02:30; the clocks go from 02:00 to 03:00 on 28 March 2027. */
const nightly = (from = '20270327') => event(`DTSTART;TZID=Europe/Berlin:${from}T023000`, `DTEND;TZID=Europe/Berlin:${from}T033000`, 'RRULE:FREQ=DAILY;COUNT=3');
const NIGHTS = ['03-27 02:30-03:30', '03-28 03:30-04:30', '03-29 02:30-03:30'];
const FROM_IT = ['03-28 03:30-04:30', '03-29 02:30-03:30', '03-30 02:30-03:30'];

describe('a series at a time the clocks skip', () => {
  it('is that much later in that night, and as long as ever', () => {
    expect(list(nightly())).toEqual(NIGHTS);
  });

  it('that starts in that night lasts as long as it says on the clock, in every night', () => {
    expect(list(nightly('20270328'))).toEqual(FROM_IT);
    expect(list(event('DTSTART;TZID=Europe/Berlin:20270328T023000', 'DURATION:PT1H', 'RRULE:FREQ=DAILY;COUNT=3'))).toEqual(FROM_IT);
    expect(list(event('DTSTART;TZID=Europe/Berlin:20270328T023000', 'DTEND;TZID=Europe/Berlin:20270328T033000'))).toEqual(FROM_IT.slice(0, 1));
  });

  it('in New York too, and without a zone on the clock of the device', () => {
    const lines = ['20270313T023000', '20270313T030000'];
    const want = ['03-13 02:30-03:00', '03-14 03:30-04:00', '03-15 02:30-03:00'];
    expect(list(event(`DTSTART;TZID=America/New_York:${lines[0]}`, `DTEND;TZID=America/New_York:${lines[1]}`, 'RRULE:FREQ=DAILY;COUNT=3'), 'America/New_York')).toEqual(want);
    process.env.TZ = 'America/New_York';
    expect(new Date(2027, 2, 1).getTimezoneOffset()).toBe(300);
    expect(list(event(`DTSTART:${lines[0]}`, `DTEND:${lines[1]}`, 'RRULE:FREQ=DAILY;COUNT=3'), 'America/New_York')).toEqual(want);
  });

  it.each([0, 1, 2])('renamed for all from night %i, no night moves', (i) => {
    expect(edit(nightly(), i, { title: 'New' }, 'all').map((o) => list(o))).toEqual([NIGHTS]);
    expect(edit(nightly('20270328'), i, { title: 'New' }, 'all').map((o) => list(o))).toEqual([FROM_IT]);
  });

  it('renamed from that night on, or that night only, no night moves', () => {
    expect(edit(nightly(), 1, { title: 'New' }, 'future').map((o) => list(o))).toEqual([NIGHTS.slice(0, 1), NIGHTS.slice(1)]);
    expect(edit(nightly(), 1, { title: 'New' }, 'single').map((o) => list(o))).toEqual([NIGHTS]);
  });

  it('gets the time typed in that night', () => {
    const at = { start: new Date('2027-03-28T05:00:00+02:00'), end: new Date('2027-03-28T06:00:00+02:00') };
    expect(edit(nightly(), 1, at, 'all').map((o) => list(o))).toEqual([['03-27 05:00-06:00', '03-28 05:00-06:00', '03-29 05:00-06:00']]);
  });

  it('gets a new length typed in that night', () => {
    expect(edit(nightly(), 1, { end: new Date('2027-03-28T05:30:00+02:00') }, 'all').map((o) => list(o))).toEqual([['03-27 02:30-04:30', '03-28 03:30-05:30', '03-29 02:30-04:30']]);
  });

  it('can be moved to such a time from another night', () => {
    const o = event('DTSTART;TZID=Europe/Berlin:20270328T093000', 'DTEND;TZID=Europe/Berlin:20270328T103000', 'RRULE:FREQ=DAILY;COUNT=3');
    expect(edit(o, 1, { start: new Date('2027-03-29T02:30:00+02:00'), end: new Date('2027-03-29T03:30:00+02:00') }, 'all').map((x) => list(x))).toEqual([FROM_IT]);
  });
});

describe('times around a change of the clocks', () => {
  it('go from UTC to a zone and back as the platform has them, hour by hour', () => {
    for (const [tzid, days] of [['America/New_York', ['2027-03-13', '2027-11-06']], ['Europe/Berlin', ['2027-03-27', '2027-10-30']], ['Australia/Lord_Howe', ['2027-04-03', '2027-10-02']]] as const) {
      const zone = ICAL.TimezoneService.get(ensureTimezone(tzid)!)!;
      for (const day of days) {
        for (let h = 0; h < 72; h++) {
          const at = new Date(Date.parse(`${day}T00:15:00Z`) + h * 3600000);
          const local = ICAL.Time.fromJSDate(at, true).convertToZone(zone);
          expect(local.toString().slice(5, 16).replace('T', ' ')).toBe(inZone(at, tzid));
          expect(skippedSeconds(local)).toBe(0);
        }
      }
    }
  });

  it('and in any order, over two years', () => {
    // The offset of a day without a change is remembered: whichever hour asks first must not decide for a day that has one.
    for (const tzid of ['America/New_York', 'Europe/Berlin', 'Australia/Lord_Howe', 'America/Santiago', 'Pacific/Auckland']) {
      const zone = ICAL.TimezoneService.get(ensureTimezone(tzid)!)!;
      for (let i = 0; i < 2920; i++) {
        const at = new Date(Date.UTC(2026, 0, 1, 0, 15) + ((i * 1229) % 2920) * 6 * 3600000);
        expect(ICAL.Time.fromJSDate(at, true).convertToZone(zone).toString().slice(5, 16).replace('T', ' '), `${tzid} ${at.toISOString()}`).toBe(inZone(at, tzid));
      }
    }
  });

  it('knows the hour that is skipped, to the second', () => {
    const berlin = ICAL.TimezoneService.get(ensureTimezone('Europe/Berlin')!)!;
    const at = (hour: number, minute: number, second: number) => skippedSeconds(ICAL.Time.fromData({ year: 2027, month: 3, day: 28, hour, minute, second, isDate: false }, berlin));
    expect([at(1, 59, 59), at(2, 0, 0), at(2, 59, 59), at(3, 0, 0)]).toEqual([0, 3600, 3600, 0]);
  });
});
