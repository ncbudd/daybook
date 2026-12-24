// Edits of a whole repeating event, or of it from one instance on: its
// excluded and added dates, and its overrides, move with it (audit BUG-1 to
// BUG-4, 2026-11-09). The tests run on Europe/Berlin clocks; the series are in
// America/New_York (the owner's zone), whose clocks change a week after
// Berlin's, on 1 November 2026.
import { describe, expect, it } from 'vitest';
import { movedEventData } from '@/lib/actions';
import { eventDataFor, expandEvent, updateEvent, type WriteOp } from './events';
import { parseObject, type ParsedObject } from './parse';
import { ruleFollowingStart } from './recurrence';
import type { EditScope, Occurrence } from './types';

let n = 0;
const parse = (data: string): ParsedObject =>
  parseObject({ url: `https://x.test/cal/s${n++}.ics`, etag: '"1"', calendarId: 'cal', data: data.replace(/\r?\n/g, '\r\n') })!;
const ics = (...vevents: string[]) => `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:test\n${vevents.join('\n')}\nEND:VCALENDAR`;
const dataOf = (op: WriteOp) => (op as { data: string }).data;

/** A moment on the clock of New York: "2026-10-05 09:00". */
const ny = (d: Date) => d.toLocaleString('sv-SE', { timeZone: 'America/New_York', hour12: false }).slice(0, 16);
/** The moment New York's clock shows `wall` ("2026-10-26 10:00"); EDT until 1 November 2026, EST after. */
const atNy = (wall: string) => new Date(`${wall.replace(' ', 'T')}:00${wall < '2026-11-01 02:00' ? '-04:00' : '-05:00'}`);
/** A local day (all-day instances): "2026-10-05". */
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const OCT = new Date('2026-10-01T00:00:00Z');
const DEC = new Date('2026-12-01T00:00:00Z');

/** Instances as "2026-10-05 09:00" (with the title when it is not `plain`), in order. */
function timed(objs: ParsedObject[], plain = 'Standup', from = OCT, to = DEC): string[] {
  return objs
    .flatMap((o) => expandEvent(o, from, to))
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .map((o) => `${ny(o.start)}${o.title === plain ? '' : ` ${o.title}`}`);
}

function allDays(objs: ParsedObject[], plain = 'Trash', from = new Date(2026, 9, 1), to = new Date(2026, 11, 1, 12)): string[] {
  return objs
    .flatMap((o) => expandEvent(o, from, to))
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .map((o) => `${day(o.start)}${o.allDay ? '' : ' timed'}${o.title === plain ? '' : ` ${o.title}`}`);
}

const occAt = (obj: ParsedObject, pick: (o: Occurrence) => boolean, from = OCT, to = DEC) => {
  const occ = expandEvent(obj, from, to).find(pick);
  if (!occ) throw new Error('no such instance');
  return occ;
};

/** The objects an edit leaves: the one edited and, for "this and following", the new series. */
const results = (ops: WriteOp[]) => ops.filter((op) => op.type !== 'delete').map((op) => parse(dataOf(op)));

/** A drag as moveOccurrence saves it. */
function drag(obj: ParsedObject, occ: Occurrence, start: Date, end: Date, scope: EditScope, allDay = occ.allDay) {
  const moved = movedEventData(eventDataFor(obj, occ), occ, start, end, allDay, scope);
  return { ops: updateEvent(obj, occ, moved.data, moved.scope), scope: moved.scope, data: moved.data };
}

const WEEKLY = ics(
  `BEGIN:VEVENT
UID:weekly-ny
DTSTART;TZID=America/New_York:20261005T090000
DTEND;TZID=America/New_York:20261005T100000
RRULE:FREQ=WEEKLY;BYDAY=MO
EXDATE;TZID=America/New_York:20261019T090000
EXDATE;X-NOTE=kept;TZID=America/New_York:20261109T090000
SUMMARY:Standup
X-UNKNOWN:keep me
END:VEVENT`,
  `BEGIN:VEVENT
UID:weekly-ny
RECURRENCE-ID;TZID=America/New_York:20261012T090000
DTSTART;TZID=America/New_York:20261012T110000
DTEND;TZID=America/New_York:20261012T120000
SUMMARY:Standup (moved)
END:VEVENT`,
  `BEGIN:VEVENT
UID:weekly-ny
RECURRENCE-ID;TZID=America/New_York:20261116T090000
DTSTART;TZID=America/New_York:20261116T120000
DTEND;TZID=America/New_York:20261116T130000
SUMMARY:Standup (noon)
END:VEVENT`,
);

describe('"All events": excluded dates and overrides move with the series (BUG-1)', () => {
  it('a new time keeps deleted instances deleted and moved ones moved, on both sides of a change of the clocks', () => {
    const obj = parse(WEEKLY);
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-26 09:00');
    const ops = updateEvent(obj, occ, { ...eventDataFor(obj, occ), start: atNy('2026-10-26 10:00'), end: atNy('2026-10-26 11:00') }, 'all');
    expect(timed(results(ops))).toEqual([
      '2026-10-05 10:00',
      '2026-10-12 11:00 Standup (moved)',
      '2026-10-26 10:00',
      '2026-11-02 10:00',
      '2026-11-16 12:00 Standup (noon)',
      '2026-11-23 10:00',
      '2026-11-30 10:00',
    ]);
    const text = dataOf(ops[0]);
    expect(text).toContain('EXDATE;TZID=America/New_York:20261019T100000');
    // Parameters of its own stay on an EXDATE, and properties the app does not know on the event.
    expect(text).toMatch(/EXDATE;X-NOTE=kept;TZID=America\/New_York:20261109T100000/);
    expect(text).toContain('X-UNKNOWN:keep me');
    expect(text).toContain('RECURRENCE-ID;TZID=America/New_York:20261012T100000');
    expect(text).toContain('RECURRENCE-ID;TZID=America/New_York:20261116T100000');
  });

  it('moves several dates on one EXDATE line together, and one written in UTC by the clock of the series', () => {
    const obj = parse(
      ics(`BEGIN:VEVENT
UID:multi
DTSTART;TZID=America/New_York:20261005T090000
DTEND;TZID=America/New_York:20261005T100000
RRULE:FREQ=WEEKLY;BYDAY=MO
EXDATE;TZID=America/New_York:20261019T090000,20261102T090000
EXDATE:20261116T140000Z
SUMMARY:Standup
END:VEVENT`),
    );
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-05 09:00');
    const ops = updateEvent(obj, occ, { ...eventDataFor(obj, occ), start: atNy('2026-10-05 08:30'), end: atNy('2026-10-05 09:30') }, 'all');
    expect(timed(results(ops))).toEqual(['2026-10-05 08:30', '2026-10-12 08:30', '2026-10-26 08:30', '2026-11-09 08:30', '2026-11-23 08:30', '2026-11-30 08:30']);
    expect(dataOf(ops[0])).toContain('EXDATE;TZID=America/New_York:20261019T083000,20261102T083000');
  });

  it.each([
    ['floating', '20261005T090000', '20261019T090000', 'EXDATE:20261019T100000'],
    ['UTC', '20261005T130000Z', '20261019T130000Z', 'EXDATE:20261019T140000Z'],
  ])('moves the exclusions of a %s series', (_, start, exdate, expected) => {
    const obj = parse(
      ics(`BEGIN:VEVENT
UID:plain
DTSTART:${start}
DURATION:PT1H
RRULE:FREQ=WEEKLY;COUNT=4
EXDATE:${exdate}
SUMMARY:Standup
END:VEVENT`),
    );
    const [first] = expandEvent(obj, OCT, DEC);
    const ops = updateEvent(obj, first, { ...eventDataFor(obj, first), start: new Date(first.start.getTime() + 3600000), end: new Date(first.end.getTime() + 3600000) }, 'all');
    expect(dataOf(ops[0])).toContain(expected);
    expect(expandEvent(results(ops)[0], OCT, DEC)).toHaveLength(3);
  });

  it('moves added dates (RDATE) with the series', () => {
    const obj = parse(
      ics(`BEGIN:VEVENT
UID:rdate
DTSTART;TZID=America/New_York:20261005T090000
DTEND;TZID=America/New_York:20261005T100000
RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=2
RDATE;TZID=America/New_York:20261104T090000
SUMMARY:Standup
END:VEVENT`),
    );
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-12 09:00');
    const data = eventDataFor(obj, occ);
    expect(data.ruleAsWritten).toBeDefined();
    const ops = updateEvent(obj, occ, { ...data, start: atNy('2026-10-12 10:00'), end: atNy('2026-10-12 11:00') }, 'all');
    expect(timed(results(ops))).toEqual(['2026-10-05 10:00', '2026-10-12 10:00', '2026-11-04 10:00']);
  });

  it('an all-day series moved by a day keeps its VALUE=DATE exclusions and its moved instance', () => {
    const obj = parse(
      ics(
        `BEGIN:VEVENT
UID:trash
DTSTART;VALUE=DATE:20261005
DTEND;VALUE=DATE:20261006
RRULE:FREQ=WEEKLY;BYDAY=MO
EXDATE;VALUE=DATE:20261019
SUMMARY:Trash
END:VEVENT`,
        `BEGIN:VEVENT
UID:trash
RECURRENCE-ID;VALUE=DATE:20261102
DTSTART;VALUE=DATE:20261104
DTEND;VALUE=DATE:20261105
SUMMARY:Trash (holiday)
END:VEVENT`,
      ),
    );
    const occ = occAt(obj, (o) => day(o.start) === '2026-10-26');
    const { ops, scope } = drag(obj, occ, new Date(2026, 9, 27), new Date(2026, 9, 28), 'all');
    expect(scope).toBe('all');
    expect(allDays(results(ops))).toEqual(['2026-10-06', '2026-10-13', '2026-10-27', '2026-11-04 Trash (holiday)', '2026-11-10', '2026-11-17', '2026-11-24', '2026-12-01']);
    const text = dataOf(ops[0]);
    expect(text).toContain('RRULE:FREQ=WEEKLY;BYDAY=TU');
    expect(text).toContain('EXDATE;VALUE=DATE:20261020');
    expect(text).toContain('RECURRENCE-ID;VALUE=DATE:20261103');
  });

  it('a timed series made all-day excludes the same days', () => {
    const obj = parse(WEEKLY);
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-05 09:00');
    const start = new Date(2026, 9, 5);
    const ops = updateEvent(obj, occ, { ...eventDataFor(obj, occ), allDay: true, start, end: new Date(2026, 9, 6) }, 'all');
    const out = allDays(results(ops), 'Standup');
    expect(out).not.toContain('2026-10-19');
    expect(out).not.toContain('2026-11-09');
    expect(out).toContain('2026-10-26');
    expect(dataOf(ops[0])).toContain('EXDATE;VALUE=DATE:20261019');
  });
});

describe('dragging a repeating instance to another day (BUG-2)', () => {
  const mk = (rule: string, extra = '', start = '20261005') =>
    parse(
      ics(`BEGIN:VEVENT
UID:drag
DTSTART;TZID=America/New_York:${start}T090000
DTEND;TZID=America/New_York:${start}T100000
RRULE:${rule}
${extra}SUMMARY:Standup
END:VEVENT`),
    );

  it('"All events" moves a weekly series to the new weekday, its exclusions too', () => {
    const obj = mk('FREQ=WEEKLY;BYDAY=MO', 'EXDATE;TZID=America/New_York:20261019T090000\n');
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-05 09:00');
    const { ops } = drag(obj, occ, atNy('2026-10-06 09:00'), atNy('2026-10-06 10:00'), 'all');
    expect(timed(results(ops))).toEqual(['2026-10-06 09:00', '2026-10-13 09:00', '2026-10-27 09:00', '2026-11-03 09:00', '2026-11-10 09:00', '2026-11-17 09:00', '2026-11-24 09:00']);
  });

  it('keeps the wall-clock time of every instance across the change of the clocks', () => {
    const obj = mk('FREQ=WEEKLY;BYDAY=FR', '', '20261002');
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-30 09:00');
    const { ops } = drag(obj, occ, atNy('2026-11-02 09:00'), atNy('2026-11-02 10:00'), 'all');
    expect(timed(results(ops))).toEqual(['2026-10-05 09:00', '2026-10-12 09:00', '2026-10-19 09:00', '2026-10-26 09:00', '2026-11-02 09:00', '2026-11-09 09:00', '2026-11-16 09:00', '2026-11-23 09:00', '2026-11-30 09:00']);
  });

  it('"All events" moves a monthly series to the new day of the month', () => {
    const obj = mk('FREQ=MONTHLY;BYMONTHDAY=5');
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-05 09:00');
    const { ops } = drag(obj, occ, atNy('2026-10-06 09:00'), atNy('2026-10-06 10:00'), 'all');
    expect(timed(results(ops), 'Standup', OCT, new Date('2027-01-01T12:00:00Z'))).toEqual(['2026-10-06 09:00', '2026-11-06 09:00', '2026-12-06 09:00']);
  });

  it('a monthly series on the 2nd Monday becomes the 2nd Tuesday, its excluded 2nd Monday the 2nd Tuesday', () => {
    const obj = parse(
      ics(`BEGIN:VEVENT
UID:nth
DTSTART;TZID=America/New_York:20261012T090000
DTEND;TZID=America/New_York:20261012T100000
RRULE:FREQ=MONTHLY;BYDAY=2MO
EXDATE;TZID=America/New_York:20261214T090000
SUMMARY:Standup
END:VEVENT`),
    );
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-12 09:00');
    const { ops } = drag(obj, occ, atNy('2026-10-13 09:00'), atNy('2026-10-13 10:00'), 'all');
    const text = dataOf(ops[0]);
    expect(text).toContain('RRULE:FREQ=MONTHLY;BYDAY=2TU');
    // 14 December is the 2nd Monday; the 2nd Tuesday of December 2026 is the 8th.
    expect(text).toContain('EXDATE;TZID=America/New_York:20261208T090000');
    expect(timed(results(ops), 'Standup', OCT, new Date('2027-01-20T12:00:00Z'))).toEqual(['2026-10-13 09:00', '2026-11-10 09:00', '2027-01-12 09:00']);
  });

  it('"This and following" starts the new series on the new weekday, with the dropped instance', () => {
    const obj = mk('FREQ=WEEKLY;BYDAY=MO');
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-12 09:00');
    const { ops } = drag(obj, occ, atNy('2026-10-13 09:00'), atNy('2026-10-13 10:00'), 'future');
    expect(timed(results(ops), 'Standup', OCT, new Date('2026-11-04T00:00:00Z'))).toEqual(['2026-10-05 09:00', '2026-10-13 09:00', '2026-10-20 09:00', '2026-10-27 09:00', '2026-11-03 09:00']);
  });

  it('"This and following" keeps the count of a counted series', () => {
    const obj = mk('FREQ=WEEKLY;BYDAY=MO;COUNT=4');
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-19 09:00');
    const { ops } = drag(obj, occ, atNy('2026-10-20 09:00'), atNy('2026-10-20 10:00'), 'future');
    expect(timed(results(ops))).toEqual(['2026-10-05 09:00', '2026-10-12 09:00', '2026-10-20 09:00', '2026-10-27 09:00']);
  });

  it('several weekdays all move by the same number of days', () => {
    expect(ruleFollowingStart({ freq: 'WEEKLY', interval: 1, byDay: ['MO', 'WE', 'FR'] }, atNy('2026-10-05 09:00'), atNy('2026-10-06 09:00'), 'America/New_York')).toEqual({
      freq: 'WEEKLY',
      interval: 1,
      byDay: ['TU', 'TH', 'SA'],
    });
    // Back across the start of the week.
    expect(ruleFollowingStart({ freq: 'WEEKLY', interval: 2, byDay: ['MO', 'TU'], count: 5 }, atNy('2026-10-05 09:00'), atNy('2026-10-04 09:00'), 'America/New_York')).toEqual({
      freq: 'WEEKLY',
      interval: 2,
      byDay: ['SU', 'MO'],
      count: 5,
    });
  });

  it('the last instance moved past the end of the series takes the end along', () => {
    const obj = mk('FREQ=WEEKLY;BYDAY=MO;UNTIL=20261020T035959Z');
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-19 09:00');
    const following = drag(obj, occ, atNy('2026-10-21 09:00'), atNy('2026-10-21 10:00'), 'future');
    expect(timed(results(following.ops))).toEqual(['2026-10-05 09:00', '2026-10-12 09:00', '2026-10-21 09:00']);
    const all = drag(obj, occ, atNy('2026-10-21 09:00'), atNy('2026-10-21 10:00'), 'all');
    expect(timed(results(all.ops))).toEqual(['2026-10-07 09:00', '2026-10-14 09:00', '2026-10-21 09:00']);
  });

  it('counts the days on the calendar of the series, not of the device', () => {
    // 21:00 in New York is 03:00 the next day in Berlin: a move of one hour later in New York is no change of day there.
    expect(ruleFollowingStart({ freq: 'WEEKLY', interval: 1, byDay: ['MO'] }, atNy('2026-10-05 17:00'), atNy('2026-10-05 21:00'), 'America/New_York')).toEqual({
      freq: 'WEEKLY',
      interval: 1,
      byDay: ['MO'],
    });
  });

  it('a rule the editor cannot rewrite moves the dropped instance only', () => {
    const obj = mk('FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=1');
    const occ = occAt(obj, (o) => ny(o.start) === '2026-11-02 09:00');
    const { ops, scope } = drag(obj, occ, atNy('2026-11-04 09:00'), atNy('2026-11-04 10:00'), 'all');
    expect(scope).toBe('single');
    expect(timed(results(ops))).toEqual(['2026-10-05 09:00', '2026-11-04 09:00']);
  });

  it('a move within the same day keeps the rule as written', () => {
    const obj = mk('FREQ=WEEKLY;BYDAY=MO');
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-12 09:00');
    const { data } = drag(obj, occ, atNy('2026-10-12 13:00'), atNy('2026-10-12 14:00'), 'all');
    expect(data.rrule).toEqual(eventDataFor(obj, occ).rrule);
  });
});

const SPLIT = ics(
  `BEGIN:VEVENT
UID:split
DTSTART;TZID=America/New_York:20261005T090000
DTEND;TZID=America/New_York:20261005T100000
RRULE:FREQ=WEEKLY;BYDAY=MO
EXDATE;TZID=America/New_York:20261026T090000
SUMMARY:Standup
LOCATION:Room 1
X-UNKNOWN:keep me
END:VEVENT`,
  `BEGIN:VEVENT
UID:split
RECURRENCE-ID;TZID=America/New_York:20261102T090000
DTSTART;TZID=America/New_York:20261103T150000
DTEND;TZID=America/New_York:20261103T160000
SUMMARY:Standup moved to Tue
LOCATION:Room 1
END:VEVENT`,
  `BEGIN:VEVENT
UID:split
RECURRENCE-ID;TZID=America/New_York:20261109T090000
DTSTART;TZID=America/New_York:20261109T090000
DTEND;TZID=America/New_York:20261109T100000
STATUS:CANCELLED
SUMMARY:Standup
LOCATION:Room 1
END:VEVENT`,
  `BEGIN:VEVENT
UID:split
RECURRENCE-ID;TZID=America/New_York:20261123T090000
DTSTART;TZID=America/New_York:20261123T090000
DTEND;TZID=America/New_York:20261123T100000
SUMMARY:Standup
LOCATION:Room 1
DESCRIPTION:Bring the report
END:VEVENT`,
);

describe('"This and following" carries later overrides and exclusions (BUG-3)', () => {
  it('a change of title keeps every later moved and cancelled instance', () => {
    const obj = parse(SPLIT);
    const before = timed([obj]);
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-12 09:00');
    const ops = updateEvent(obj, occ, { ...eventDataFor(obj, occ), title: 'Sync' }, 'future');
    expect(ops.map((o) => o.type)).toEqual(['update', 'create']);
    const after = timed(results(ops), 'Sync');
    expect(before).toEqual(['2026-10-05 09:00', '2026-10-12 09:00', '2026-10-19 09:00', '2026-11-03 15:00 Standup moved to Tue', '2026-11-16 09:00', '2026-11-23 09:00', '2026-11-30 09:00']);
    expect(after).toEqual([
      '2026-10-05 09:00 Standup',
      '2026-10-12 09:00',
      '2026-10-19 09:00',
      '2026-11-03 15:00 Standup moved to Tue',
      '2026-11-16 09:00',
      // The override that kept the series' title takes the new one.
      '2026-11-23 09:00',
      '2026-11-30 09:00',
    ]);
    const created = dataOf(ops[1]);
    expect(created).toContain('X-UNKNOWN:keep me');
    expect(created).toContain('DESCRIPTION:Bring the report');
    // One UID for the new series and its overrides.
    expect(new Set(created.match(/^UID:.*$/gm)).size).toBe(1);
  });

  it('a new time re-keys the carried exclusions and overrides, across the change of the clocks', () => {
    const obj = parse(SPLIT);
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-12 09:00');
    const ops = updateEvent(obj, occ, { ...eventDataFor(obj, occ), start: atNy('2026-10-12 10:00'), end: atNy('2026-10-12 11:00') }, 'future');
    expect(timed(results(ops))).toEqual([
      '2026-10-05 09:00',
      '2026-10-12 10:00',
      '2026-10-19 10:00',
      '2026-11-03 15:00 Standup moved to Tue',
      '2026-11-16 10:00',
      // Never moved on its own: it moves with the series.
      '2026-11-23 10:00',
      '2026-11-30 10:00',
    ]);
    const created = dataOf(ops[1]);
    expect(created).toContain('EXDATE;TZID=America/New_York:20261026T100000');
    expect(created).toContain('RECURRENCE-ID;TZID=America/New_York:20261109T100000');
    // The old series keeps none of them.
    expect(dataOf(ops[0])).not.toContain('RECURRENCE-ID');
  });

  it('an all-day series dragged one day later from an instance on', () => {
    const obj = parse(
      ics(
        `BEGIN:VEVENT
UID:trash-split
DTSTART;VALUE=DATE:20261005
DTEND;VALUE=DATE:20261006
RRULE:FREQ=WEEKLY;BYDAY=MO
EXDATE;VALUE=DATE:20261026
SUMMARY:Trash
END:VEVENT`,
        `BEGIN:VEVENT
UID:trash-split
RECURRENCE-ID;VALUE=DATE:20261109
DTSTART;VALUE=DATE:20261109
DTEND;VALUE=DATE:20261110
STATUS:CANCELLED
SUMMARY:Trash
END:VEVENT`,
      ),
    );
    const occ = occAt(obj, (o) => day(o.start) === '2026-10-19');
    const { ops } = drag(obj, occ, new Date(2026, 9, 20), new Date(2026, 9, 21), 'future');
    expect(allDays(results(ops))).toEqual(['2026-10-05', '2026-10-12', '2026-10-20', '2026-11-03', '2026-11-17', '2026-11-24', '2026-12-01']);
    expect(dataOf(ops[1])).toContain('RECURRENCE-ID;VALUE=DATE:20261110');
  });

  it('drops an override whose instance a new rule no longer has', () => {
    const obj = parse(SPLIT);
    const occ = occAt(obj, (o) => ny(o.start) === '2026-10-12 09:00');
    const data = eventDataFor(obj, occ);
    const ops = updateEvent(obj, occ, { ...data, rrule: { freq: 'WEEKLY', interval: 2, byDay: ['MO'] } }, 'future');
    // Every other week from 12 October: 26 Oct (excluded), 9 Nov (cancelled), 23 Nov.
    expect(timed(results(ops))).toEqual(['2026-10-05 09:00', '2026-10-12 09:00', '2026-11-23 09:00']);
    expect(dataOf(ops[1])).not.toContain('moved to Tue');
  });
});

describe('"All events" reaches instances edited on their own (BUG-4)', () => {
  const S = ics(`BEGIN:VEVENT
UID:w3
DTSTART;TZID=America/New_York:20261005T090000
DTEND;TZID=America/New_York:20261005T100000
RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4
SUMMARY:Standup
LOCATION:Room 1
BEGIN:VALARM
ACTION:DISPLAY
DESCRIPTION:Standup
TRIGGER:-PT10M
END:VALARM
END:VEVENT`);

  function moveOneThenEditAll(title: string) {
    let obj = parse(S);
    const o12 = occAt(obj, (o) => ny(o.start) === '2026-10-12 09:00');
    let ops = updateEvent(obj, o12, { ...eventDataFor(obj, o12), title, start: atNy('2026-10-12 10:00'), end: atNy('2026-10-12 11:00') }, 'single');
    obj = parse(dataOf(ops[0]));
    const o5 = occAt(obj, (o) => ny(o.start) === '2026-10-05 09:00');
    ops = updateEvent(obj, o5, { ...eventDataFor(obj, o5), title: 'Daily sync', location: 'Room 2', alarms: [15] }, 'all');
    return expandEvent(parse(dataOf(ops[0])), OCT, DEC);
  }

  it('a rename, a new place and new reminders reach an instance that was only moved', () => {
    const after = moveOneThenEditAll('Standup');
    expect(after.map((o) => [ny(o.start), o.title, o.location, o.alarms])).toEqual([
      ['2026-10-05 09:00', 'Daily sync', 'Room 2', [15]],
      ['2026-10-12 10:00', 'Daily sync', 'Room 2', [15]],
      ['2026-10-19 09:00', 'Daily sync', 'Room 2', [15]],
      ['2026-10-26 09:00', 'Daily sync', 'Room 2', [15]],
    ]);
  });

  it('a title the instance has of its own stays', () => {
    const after = moveOneThenEditAll('Standup (moved)');
    expect(after.map((o) => [ny(o.start), o.title, o.location])).toContainEqual(['2026-10-12 10:00', 'Standup (moved)', 'Room 2']);
  });
});

describe('cross-timezone RECURRENCE-ID and "future" on a moved override', () => {
  it('matches overrides whose RECURRENCE-ID uses UTC or another TZID and preserves their instant in ridTime', () => {
    const obj = parse(
      ics(
        `BEGIN:VEVENT
UID:xtz
DTSTART;TZID=America/New_York:20261005T090000
DTEND;TZID=America/New_York:20261005T100000
RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=3
SUMMARY:Standup
END:VEVENT`,
        // 09:00 EDT = 13:00Z = 14:00 BST (Europe/London)
        `BEGIN:VEVENT
UID:xtz
RECURRENCE-ID;TZID=Europe/London:20261012T140000
DTSTART;TZID=America/New_York:20261012T110000
DTEND;TZID=America/New_York:20261012T120000
SUMMARY:London-rid override
END:VEVENT`,
        `BEGIN:VEVENT
UID:xtz
RECURRENCE-ID:20261019T130000Z
DTSTART;TZID=America/New_York:20261019T150000
DTEND;TZID=America/New_York:20261019T160000
SUMMARY:UTC-rid override
END:VEVENT`,
      ),
    );
    const occs = expandEvent(obj, OCT, DEC);
    expect(occs.map((o) => [ny(o.start), o.title])).toEqual([
      ['2026-10-05 09:00', 'Standup'],
      ['2026-10-12 11:00', 'London-rid override'],
      ['2026-10-19 15:00', 'UTC-rid override'],
    ]);
    // Editing the London-TZID override via eventDataFor + updateEvent('single') updates it in place (no duplicate).
    const londonOcc = occs[1];
    expect(eventDataFor(obj, londonOcc).title).toBe('London-rid override');
    const [op] = updateEvent(obj, londonOcc, { ...eventDataFor(obj, londonOcc), title: 'London updated' }, 'single');
    expect(timed([parse(dataOf(op))])).toEqual([
      '2026-10-05 09:00',
      '2026-10-12 11:00 London updated',
      '2026-10-19 15:00 UTC-rid override',
    ]);
  });

  it('updateEvent("future") on a moved override does not resurrect future EXDATEs or delete future overrides', () => {
    const obj = parse(
      ics(
        `BEGIN:VEVENT
UID:moved-future
DTSTART;TZID=America/New_York:20261005T090000
DTEND;TZID=America/New_York:20261005T100000
RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=5
EXDATE;TZID=America/New_York:20261019T090000
SUMMARY:Standup
END:VEVENT`,
        // Mon Oct 12 was moved to Tue Oct 13 at 09:00.
        `BEGIN:VEVENT
UID:moved-future
RECURRENCE-ID;TZID=America/New_York:20261012T090000
DTSTART;TZID=America/New_York:20261013T090000
DTEND;TZID=America/New_York:20261013T100000
SUMMARY:Standup (Tue)
END:VEVENT`,
        // Future override on Mon Oct 26.
        `BEGIN:VEVENT
UID:moved-future
RECURRENCE-ID;TZID=America/New_York:20261026T090000
DTSTART;TZID=America/New_York:20261026T140000
DTEND;TZID=America/New_York:20261026T150000
SUMMARY:Special Oct 26
END:VEVENT`,
      ),
    );
    const movedOcc = occAt(obj, (o) => ny(o.start) === '2026-10-13 09:00');
    const ops = updateEvent(obj, movedOcc, { ...eventDataFor(obj, movedOcc), title: 'Renamed' }, 'future');
    const after = timed(results(ops), 'Renamed');
    // Oct 19 stays excluded (not resurrected), Oct 26 keeps its Special override (not deleted).
    expect(after).not.toContain('2026-10-19 09:00');
    expect(after).toContain('2026-10-26 14:00 Special Oct 26');
    expect(dataOf(ops[1])).toContain('EXDATE;TZID=America/New_York:20261019T090000');
    expect(dataOf(ops[1])).toContain('RECURRENCE-ID;TZID=America/New_York:20261026T090000');
  });
});
