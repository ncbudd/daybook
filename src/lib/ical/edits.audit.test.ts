// Edits that must change what the user changed and nothing else (audit 2026-12-21).
import { afterEach, describe, expect, it } from 'vitest';
import { createEventIcs, deleteEvent, editsOnto, eventDataFor, expandEvent, updateEvent, type WriteOp } from './events';
import { parseObject, type ParsedObject } from './parse';
import { saysTheSame } from './same';
import { createTaskIcs, emptyTask, readTask, setTaskCompleted, taskEditsOnto, tasksInRange, updateTaskIcs } from './tasks';
import { resolveTzid, WINDOWS_ZONES } from './timezone';
import type { EventData, Occurrence } from './types';

let n = 0;
const parse = (data: string): ParsedObject => parseObject({ url: `https://x.test/cal/e${n++}.ics`, etag: '"1"', calendarId: 'cal', data: data.replace(/\r?\n/g, '\r\n') })!;
const ics = (...parts: string[]) => `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:test\n${parts.join('\n')}\nEND:VCALENDAR`;
const vevent = (...lines: string[]) => `BEGIN:VEVENT\nUID:u\nDTSTAMP:20260101T000000Z\n${lines.join('\n')}\nEND:VEVENT`;
const dataOf = (op: WriteOp) => (op as { data: string }).data;
const TZ = process.env.TZ;
afterEach(() => {
  process.env.TZ = TZ;
});

const FROM = new Date('2026-09-01T00:00:00Z');
const TO = new Date('2027-01-01T00:00:00Z');
const inZone = (d: Date, zone = 'Europe/Berlin') => d.toLocaleString('sv-SE', { timeZone: zone, hour12: false }).slice(0, 16);
const list = (o: ParsedObject, zone?: string) => expandEvent(o, FROM, TO).map((x) => `${inZone(x.start, zone)}-${inZone(x.end, zone).slice(11)} ${x.title}`);
const at = (o: ParsedObject, wall: string, zone?: string) => expandEvent(o, FROM, TO).find((x) => inZone(x.start, zone) === wall)!;

/** Saves the form opened on `occ` with `change` made in it. */
function edit(o: ParsedObject, occ: Occurrence, change: Partial<EventData>, scope: 'all' | 'future' | 'single'): ParsedObject[] {
  return updateEvent(o, occ, { ...eventDataFor(o, occ), ...change }, scope).map((op) => parse(dataOf(op)));
}

describe('an edit of the series from an instance changed on its own', () => {
  const series = () =>
    parse(
      ics(
        vevent('DTSTART;TZID=Europe/Berlin:20261005T090000', 'DTEND;TZID=Europe/Berlin:20261005T100000', 'RRULE:FREQ=WEEKLY;COUNT=4', 'SUMMARY:Standup', 'LOCATION:Room 1'),
        vevent('RECURRENCE-ID;TZID=Europe/Berlin:20261012T090000', 'DTSTART;TZID=Europe/Berlin:20261012T140000', 'DTEND;TZID=Europe/Berlin:20261012T160000', 'SUMMARY:Standup (long)', 'LOCATION:Room 2'),
      ),
    );

  it('all events: only the changed field reaches the series', () => {
    const o = series();
    const [after] = edit(o, at(o, '2026-10-12 14:00'), { description: 'Bring notes' }, 'all');
    expect(list(after)).toEqual(['2026-10-05 09:00-10:00 Standup', '2026-10-12 14:00-16:00 Standup (long)', '2026-10-19 09:00-10:00 Standup', '2026-10-26 09:00-10:00 Standup']);
    expect(expandEvent(after, FROM, TO).map((x) => [x.location, x.description])).toEqual([['Room 1', 'Bring notes'], ['Room 2', 'Bring notes'], ['Room 1', 'Bring notes'], ['Room 1', 'Bring notes']]);
  });

  it('all events: a title typed there is the title of all, the clicked one included', () => {
    const o = series();
    const [after] = edit(o, at(o, '2026-10-12 14:00'), { title: 'Sync' }, 'all');
    expect(list(after)).toEqual(['2026-10-05 09:00-10:00 Sync', '2026-10-12 14:00-16:00 Sync', '2026-10-19 09:00-10:00 Sync', '2026-10-26 09:00-10:00 Sync']);
  });

  it('all events: a new time moves the series by as much, and keeps its length', () => {
    const o = series();
    const occ = at(o, '2026-10-12 14:00');
    const later = (d: Date) => new Date(d.getTime() + 30 * 60000);
    const [after] = edit(o, occ, { start: later(occ.start), end: later(occ.end) }, 'all');
    expect(list(after)).toEqual(['2026-10-05 09:30-10:30 Standup', '2026-10-12 14:30-16:30 Standup (long)', '2026-10-19 09:30-10:30 Standup', '2026-10-26 09:30-10:30 Standup']);
  });

  it('this and following: the same', () => {
    const o = series();
    const [before, after] = edit(o, at(o, '2026-10-12 14:00'), { description: 'Bring notes' }, 'future');
    expect(list(before)).toEqual(['2026-10-05 09:00-10:00 Standup']);
    expect(list(after)).toEqual(['2026-10-12 14:00-16:00 Standup (long)', '2026-10-19 09:00-10:00 Standup', '2026-10-26 09:00-10:00 Standup']);
    expect(expandEvent(after, FROM, TO).map((x) => x.description)).toEqual(['Bring notes', 'Bring notes', 'Bring notes']);
  });
});

it('an overnight series keeps its length when edited from the night the clocks change', () => {
  const o = parse(ics(vevent('DTSTART;TZID=Europe/Berlin:20261023T220000', 'DTEND;TZID=Europe/Berlin:20261024T060000', 'RRULE:FREQ=DAILY;COUNT=4', 'SUMMARY:Night')));
  const [after] = edit(o, at(o, '2026-10-24 22:00'), { title: 'Shift' }, 'all');
  expect(list(after)).toEqual(['2026-10-23 22:00-06:00 Shift', '2026-10-24 22:00-06:00 Shift', '2026-10-25 22:00-06:00 Shift', '2026-10-26 22:00-06:00 Shift']);
});

describe('a zone only the item itself defines', () => {
  const ZONE = 'BEGIN:VTIMEZONE\nTZID:Customized Time Zone\nBEGIN:STANDARD\nDTSTART:19700101T000000\nTZOFFSETFROM:-0500\nTZOFFSETTO:-0500\nEND:STANDARD\nEND:VTIMEZONE';

  it('stays on the event through edits, moves and splits', () => {
    const o = parse(ics(ZONE, vevent('DTSTART;TZID=Customized Time Zone:20261005T200000', 'DTEND;TZID=Customized Time Zone:20261005T210000', 'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=3', 'SUMMARY:Call')));
    const occ = expandEvent(o, FROM, TO)[1];
    const starts = (x: ParsedObject) => expandEvent(x, FROM, TO).map((y) => y.start.toISOString());
    expect(starts(o)).toEqual(['2026-10-06T01:00:00.000Z', '2026-10-13T01:00:00.000Z', '2026-10-20T01:00:00.000Z']);
    const [renamed] = edit(o, occ, { title: 'New' }, 'all');
    expect(renamed.data).toContain('DTSTART;TZID=Customized Time Zone:20261005T200000');
    expect(starts(renamed)).toEqual(starts(o));
    const hour = (d: Date) => new Date(d.getTime() + 3600000);
    const [moved] = edit(o, occ, { start: hour(occ.start), end: hour(occ.end) }, 'all');
    expect(moved.data).toContain('DTSTART;TZID=Customized Time Zone:20261005T210000');
    const [before, after] = edit(o, occ, { title: 'New' }, 'future');
    expect([...starts(before), ...starts(after)]).toEqual(starts(o));
  });

  it('is written as the same instant where the definition is not at hand', () => {
    const data = eventDataFor(parse(ics(vevent('DTSTART:20261005T200000Z', 'DTEND:20261005T210000Z', 'SUMMARY:x'))), { start: new Date(0), end: new Date(0) });
    expect(createEventIcs({ ...data, timezone: 'Customized Time Zone' })).toContain('DTSTART:20261005T200000Z');
  });

  it('knows a platform zone for every Windows name', () => {
    expect(Object.keys(WINDOWS_ZONES).filter((name) => !resolveTzid(name))).toEqual([]);
    expect(Object.keys(WINDOWS_ZONES).length).toBeGreaterThan(130);
  });
});

it('an all-day series whose UNTIL has a time keeps its last day, west of UTC too', () => {
  process.env.TZ = 'America/New_York';
  expect(new Date(2026, 9, 5).getTimezoneOffset()).toBe(240);
  const o = parse(ics(vevent('DTSTART;VALUE=DATE:20261005', 'DTEND;VALUE=DATE:20261006', 'RRULE:FREQ=DAILY;UNTIL=20261008T000000Z', 'SUMMARY:Trip')));
  const days = (x: ParsedObject) => expandEvent(x, FROM, TO).map((y) => y.start.getDate());
  expect(days(o)).toEqual([5, 6, 7, 8]);
  const [after] = edit(o, expandEvent(o, FROM, TO)[1], { title: 'Trip!' }, 'all');
  expect(days(after)).toEqual([5, 6, 7, 8]);
});

describe('reminders of another kind', () => {
  const MAIL = 'BEGIN:VALARM\nACTION:EMAIL\nATTENDEE:mailto:a@example.org\nSUMMARY:Soon\nDESCRIPTION:Soon\nTRIGGER:-PT1H\nEND:VALARM';

  it('an e-mail reminder of an event stays one while its time stays', () => {
    const o = parse(ics(vevent('DTSTART:20261005T200000Z', 'DTEND:20261005T210000Z', 'SUMMARY:x', MAIL)));
    const occ = expandEvent(o, FROM, TO)[0];
    const [after] = edit(o, occ, { title: 'y', alarms: [10, 60] }, 'all');
    expect(after.data.match(/ACTION:\w+/g)!.sort()).toEqual(['ACTION:DISPLAY', 'ACTION:EMAIL']);
    expect(after.data).toContain('ATTENDEE:mailto:a@example.org');
    expect(edit(o, occ, { alarms: [10] }, 'all')[0].data).not.toContain('ACTION:EMAIL');
  });

  it('and one of a task, also when only its due time moves', () => {
    const o = parse(ics(`BEGIN:VTODO\nUID:t\nDTSTAMP:20260101T000000Z\nDTSTART:20261005T180000Z\nDUE:20261005T200000Z\nSUMMARY:x\n${MAIL}\nEND:VTODO`));
    const task = readTask(o)!;
    expect(task.alarms).toEqual([180]);
    const same = parse(updateTaskIcs(o, { ...task, title: 'y' }));
    expect(same.data).toContain('ACTION:EMAIL');
    expect(same.data).toContain('TRIGGER:-PT1H');
    const later = parse(updateTaskIcs(o, { ...task, due: new Date('2026-10-05T21:00:00Z') }));
    expect(later.data).toContain('ACTION:EMAIL');
    expect(readTask(later)!.alarms).toEqual([180]);
  });
});

it('deleting from a date on does not bring back a rule that had ended', () => {
  const o = parse(ics(vevent('DTSTART;TZID=Europe/Berlin:20261005T090000', 'DTEND;TZID=Europe/Berlin:20261005T100000', 'RRULE:FREQ=DAILY;COUNT=2', 'RDATE;TZID=Europe/Berlin:20261020T090000,20261021T090000', 'SUMMARY:x')));
  expect(list(o)).toHaveLength(4);
  const [op] = deleteEvent(o, at(o, '2026-10-21 09:00'), 'future');
  expect(list(parse(dataOf(op)))).toEqual(['2026-10-05 09:00-10:00 x', '2026-10-06 09:00-10:00 x', '2026-10-20 09:00-10:00 x']);
  const until = parse(o.data.replace('COUNT=2', 'UNTIL=20261006T070000Z'));
  const [second] = deleteEvent(until, at(until, '2026-10-21 09:00'), 'future');
  expect(list(parse(dataOf(second)))).toHaveLength(3);
});

describe('a form open while the item changes', () => {
  const one = (title: string, location: string, hour = '20', rule = '') =>
    ics(vevent(`DTSTART:20261005T${hour}0000Z`, `DTEND:20261005T${hour}3000Z`, `SUMMARY:${title}`, `LOCATION:${location}`, ...(rule ? [rule] : [])));

  it('takes only what was changed in it', () => {
    const opened = parse(one('Lunch', 'Here'));
    const occ = expandEvent(opened, FROM, TO)[0];
    const shown = eventDataFor(opened, occ);
    const now = parse(one('Lunch', 'There', '21'));
    const merged = editsOnto(opened.data, now, occ, shown, { ...shown, title: 'Dinner' })!;
    expect(merged).toMatchObject({ title: 'Dinner', location: 'There', start: new Date('2026-10-05T21:00:00Z') });
  });

  it('does not guess when the dates of a series changed', () => {
    const opened = parse(one('Lunch', 'Here', '20', 'RRULE:FREQ=DAILY;COUNT=3'));
    const occ = expandEvent(opened, FROM, TO)[1];
    const shown = eventDataFor(opened, occ);
    const edited = { ...shown, title: 'Dinner' };
    expect(editsOnto(opened.data, parse(one('Lunch', 'Here', '21', 'RRULE:FREQ=DAILY;COUNT=3')), occ, shown, edited)).toBeNull();
    expect(editsOnto(opened.data, parse(one('Lunch', 'There', '20', 'RRULE:FREQ=DAILY;COUNT=3')), occ, shown, edited)).toMatchObject({ title: 'Dinner', location: 'There' });
  });

  it('does not complete a repeating task twice', () => {
    const due = new Date(2026, 9, 5);
    const shown = emptyTask({ uid: 't', title: 'Bins', due, rrule: { freq: 'WEEKLY', interval: 1 } });
    const done = { ...shown, title: 'Bins out', completed: true, status: 'COMPLETED' as const, completedAt: new Date() };
    const movedOn = { ...shown, due: new Date(2026, 9, 12) };
    expect(taskEditsOnto(shown, done, movedOn)).toMatchObject({ title: 'Bins out', completed: false, status: 'NEEDS-ACTION', due: movedOn.due });
    expect(taskEditsOnto(shown, done, { ...shown, description: 'Green' })).toMatchObject({ completed: true, description: 'Green' });
    // Only given another day there: still to be done, and done here.
    for (const day of [3, 7]) expect(taskEditsOnto(shown, done, { ...shown, due: new Date(2026, 9, day) })).toMatchObject({ completed: true, due: new Date(2026, 9, day) });
  });
});

it('tells a rewritten item from a changed one', () => {
  const a = ics(vevent('DTSTART:20261005T200000Z', 'DTEND:20261005T210000Z', 'SUMMARY:x'));
  const rewritten = ics(vevent('SUMMARY:x', 'SEQUENCE:4', 'DTEND:20261005T210000Z', 'DTSTART:20261005T200000Z', 'X-SERVER:1'));
  expect(saysTheSame(a, rewritten)).toBe(true);
  expect(saysTheSame(a, a.replace('SUMMARY:x', 'SUMMARY:y'))).toBe(false);
  expect(saysTheSame(a, 'nonsense')).toBe(false);
  const task = createTaskIcs(emptyTask({ uid: 't', title: 'x' }));
  expect(saysTheSame(task, setTaskCompleted(parse(task), true))).toBe(false);
});

describe('edits of all events (review 2026-12-21)', () => {
  const wide = (o: ParsedObject, zone: string) =>
    expandEvent(o, new Date('2026-01-01T00:00:00Z'), new Date('2028-01-01T00:00:00Z'), undefined).map((x) => `${inZone(x.start, zone)}-${inZone(x.end, zone).slice(11)}`);
  const open = (o: ParsedObject, i: number) => expandEvent(o, new Date('2026-01-01T00:00:00Z'), new Date('2028-01-01T00:00:00Z'))[i];

  it.each([
    ['America/New_York', '20261031T220000', '20261101T060000'],
    ['America/New_York', '20270313T220000', '20270314T060000'],
    ['Europe/Berlin', '20261024T220000', '20261025T060000'],
    ['Europe/Berlin', '20270321T010000', '20270321T020000'],
  ])('a title typed does not change when a series is: %s from %s', (zone, start, end) => {
    let o = parse(ics(vevent(`DTSTART;TZID=${zone}:${start}`, `DTEND;TZID=${zone}:${end}`, 'RRULE:FREQ=WEEKLY;COUNT=4', 'SUMMARY:x')));
    const before = wide(o, zone);
    for (const i of [1, 2, 0]) {
      [o] = edit(o, open(o, i), { title: `x${i}` }, 'all');
      expect(wide(o, zone)).toEqual(before);
    }
  });

  it('nor from the night the clocks change on, for the dates after it', () => {
    const o = parse(ics(vevent('DTSTART;TZID=Europe/Berlin:20261017T220000', 'DTEND;TZID=Europe/Berlin:20261018T060000', 'RRULE:FREQ=WEEKLY;COUNT=4', 'SUMMARY:x')));
    const parts = edit(o, open(o, 1), { title: 'y' }, 'future');
    expect(parts.flatMap((p) => wide(p, 'Europe/Berlin'))).toEqual(wide(o, 'Europe/Berlin'));
  });

  describe('in the form of an instance moved on its own', () => {
    const series = () =>
      parse(
        ics(
          vevent('DTSTART;TZID=Europe/Berlin:20261005T090000', 'DTEND;TZID=Europe/Berlin:20261005T100000', 'RRULE:FREQ=WEEKLY;COUNT=4', 'SUMMARY:x'),
          vevent('RECURRENCE-ID;TZID=Europe/Berlin:20261012T090000', 'DTSTART;TZID=Europe/Berlin:20261013T140000', 'DTEND;TZID=Europe/Berlin:20261013T160000', 'SUMMARY:x'),
        ),
      );
    const times = (o: ParsedObject) => list(o).map((x) => x.slice(0, 16));

    it('another time zone alone moves nothing', () => {
      const o = series();
      const [after] = edit(o, at(o, '2026-10-13 14:00'), { timezone: 'Europe/London' }, 'all');
      expect(after.data).toContain('DTSTART;TZID=Europe/London:20261005T080000');
      expect(list(after)).toEqual(list(o));
      const parts = edit(o, at(o, '2026-10-13 14:00'), { timezone: 'Europe/London' }, 'future');
      expect(parts.flatMap((p) => list(p))).toEqual(list(o));
    });

    it('made all-day, every date keeps its day', () => {
      const o = series();
      const day = { allDay: true, start: new Date(2026, 9, 13), end: new Date(2026, 9, 14) };
      const [after] = edit(o, at(o, '2026-10-13 14:00'), day, 'all');
      expect(times(after)).toEqual(['2026-10-05 00:00', '2026-10-13 00:00', '2026-10-19 00:00', '2026-10-26 00:00']);
      const parts = edit(o, at(o, '2026-10-13 14:00'), day, 'future');
      expect(parts.flatMap(times)).toEqual(['2026-10-05 09:00', '2026-10-13 00:00', '2026-10-19 00:00', '2026-10-26 00:00']);
    });
  });
});

it('later dates of a repeating task follow a zone only the item defines', () => {
  const zone = ['BEGIN:VTIMEZONE', 'TZID:Customized Time Zone', 'BEGIN:STANDARD', 'DTSTART:16010101T000000', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0500', 'END:STANDARD', 'END:VTIMEZONE'].join('\n');
  const todo = 'BEGIN:VTODO\nUID:t\nDTSTAMP:20260101T000000Z\nDUE;TZID=Customized Time Zone:20261005T200000\nRRULE:FREQ=WEEKLY;BYDAY=MO\nSUMMARY:Bins\nEND:VTODO';
  const task = readTask(parse(ics(zone, todo)))!;
  const later = tasksInRange([task], new Date('2026-10-01T00:00:00Z'), new Date('2026-10-28T00:00:00Z'), true, new Date('2026-10-01T00:00:00Z'));
  expect(later.map((t) => t.due!.toISOString())).toEqual(['2026-10-06T01:00:00.000Z', '2026-10-13T01:00:00.000Z', '2026-10-20T01:00:00.000Z', '2026-10-27T01:00:00.000Z']);
});

it('a series made a single event keeps no changed dates of the old series', () => {
  const o = parse(
    ics(
      vevent('DTSTART;TZID=Europe/Berlin:20261005T090000', 'DTEND;TZID=Europe/Berlin:20261005T100000', 'RRULE:FREQ=WEEKLY;COUNT=4', 'SUMMARY:x'),
      vevent('RECURRENCE-ID;TZID=Europe/Berlin:20261012T090000', 'DTSTART;TZID=Europe/Berlin:20261013T140000', 'DTEND;TZID=Europe/Berlin:20261013T160000', 'SUMMARY:moved'),
    ),
  );
  const [after] = edit(o, at(o, '2026-10-05 09:00'), { rrule: undefined }, 'all');
  expect(after.data).not.toContain('RECURRENCE-ID');
  expect(list(after)).toEqual(['2026-10-05 09:00-10:00 x']);
});
