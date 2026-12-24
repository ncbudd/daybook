import { describe, expect, it } from 'vitest';
import { expandEvent } from './events';
import { mayOverlap, parseObject, type RawObject } from './parse';
import { readTask, tasksInRange } from './tasks';

// A long-running series is walked from near the range asked for, and an event far from it is not parsed at
// all. Neither may change what is shown: a narrow range shows what a range from the very start shows there.
let n = 0;
const raw = (body: string): RawObject => ({ url: `https://x.test/${n}.ics`, etag: `"${n++}"`, calendarId: 'c', data: `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}\r\nEND:VCALENDAR\r\n` });
function random(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}
const RANGES = [[2016, 0, 42], [2019, 2, 7], [2024, 1, 42], [2026, 9, 42], [2026, 10, 1], [2030, 5, 31]].map(([y, m, d]) => [new Date(y, m, 1), new Date(y, m, 1 + d)] as const);
const FIRST = new Date(2014, 0, 1);

/** Series and single items of every shape, the same ones each run. */
function samples(count: number) {
  const r = random(11);
  const pick = <T,>(list: T[]) => list[Math.floor(r() * list.length)];
  const two = (x: number) => String(x).padStart(2, '0');
  return Array.from({ length: count }, (_, i) => {
    const day = `${2015 + Math.floor(r() * 11)}${two(1 + Math.floor(r() * 12))}${two(1 + Math.floor(r() * 28))}`;
    const time = `T${two(Math.floor(r() * 24))}${pick(['00', '30'])}00`;
    const kind = pick(['date', 'zone', 'zone', 'zone', 'utc', 'floating']);
    const at = (d: string) => (kind === 'date' ? `;VALUE=DATE:${d}` : kind === 'utc' ? `:${d}${time}Z` : kind === 'floating' ? `:${d}${time}` : `;TZID=${['America/New_York', 'Europe/Berlin', 'Australia/Lord_Howe', 'Asia/Kolkata'][i % 4]}:${d}${time}`);
    const freq = pick(['DAILY', 'DAILY', 'WEEKLY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
    const rule = [`FREQ=${freq}`];
    if (r() < 0.5) rule.push(`INTERVAL=${1 + Math.floor(r() * 5)}`);
    if (freq === 'WEEKLY' && r() < 0.6) rule.push(`BYDAY=${pick(['MO', 'MO,WE,FR', 'SA,SU', 'TU,SU'])}`);
    if (freq === 'DAILY' && r() < 0.4) rule.push(pick(['BYDAY=MO,TU,WE,TH,FR', 'BYMONTH=1,6,12', 'BYMONTHDAY=31']));
    if (r() < 0.3) rule.push(`WKST=${pick(['SU', 'MO', 'WE'])}`);
    const ends = r();
    if (ends < 0.25) rule.push(`UNTIL=${2018 + Math.floor(r() * 10)}0615${kind === 'date' ? '' : kind === 'floating' ? 'T120000' : 'T120000Z'}`);
    else if (ends < 0.35) rule.push(`COUNT=${1 + Math.floor(r() * 900)}`);
    const single = i % 4 === 3;
    const extra = single ? '' : `RRULE:${rule.join(';')}\r\n${r() < 0.3 ? `EXDATE${at(`2026${day.slice(4)}`)}\r\n` : ''}${r() < 0.1 ? `RDATE${at(`2027${day.slice(4)}`)}\r\n` : ''}`;
    if (i % 5 === 0) return raw(`BEGIN:VTODO\r\nUID:q${i}\r\n${r() < 0.5 ? `DTSTART${at(day)}\r\n` : ''}DUE${at(day)}\r\nSUMMARY:t\r\n${extra}END:VTODO`);
    const end = single && r() < 0.7 ? `DTEND${at(`${day.slice(0, 6)}28`)}` : `DURATION:${kind === 'date' ? 'P9D' : pick(['PT1H', 'PT30H', 'P5D'])}`;
    return raw(`BEGIN:VEVENT\r\nUID:q${i}\r\nDTSTART${at(day)}\r\n${end}\r\nSUMMARY:e\r\n${extra}END:VEVENT`);
  });
}

describe('a range far into a series', () => {
  it('shows what walking it from its first date shows', () => {
    let shown = 0;
    let left = 0;
    for (const item of samples(120)) {
      for (const [from, to] of RANGES) {
        const obj = parseObject(item)!;
        if (obj.kind === 'event') {
          // Read anew each time: a stretch worked out before would answer.
          const fresh = () => ({ ...obj });
          const text = (occs: ReturnType<typeof expandEvent>) => occs.map((o) => `${o.key} ${o.start.toISOString()} ${o.end.toISOString()}`);
          const all = expandEvent(fresh(), FIRST, to).filter((o) => o.end > from || (o.allDay && o.start >= from));
          const here = expandEvent(fresh(), from, to);
          expect(text(here), item.data).toEqual(text(all));
          shown += here.length;
          if (!mayOverlap(item, from.getTime(), to.getTime())) {
            left++;
            expect(here, item.data).toEqual([]);
          }
        } else {
          const task = [readTask(obj)!];
          const dates = (a: Date) => tasksInRange(task, a, to, true, FIRST).map((t) => t.due!.getTime()).filter((d) => d >= from.getTime());
          const all = dates(FIRST);
          // From the start, only the first few hundred dates are listed.
          if (all.length && tasksInRange(task, FIRST, to, true, FIRST).length < 200) expect(dates(from), item.data).toEqual(all);
        }
      }
    }
    expect(shown).toBeGreaterThan(1000);
    expect(left).toBeGreaterThan(40);
  }, 60_000);

  it('costs as much twenty years on as in the first year', () => {
    const daily = Array.from({ length: 100 }, (_, i) => raw(`BEGIN:VEVENT\r\nUID:d${i}\r\nDTSTART;TZID=Europe/Berlin:20060102T080000\r\nDTEND;TZID=Europe/Berlin:20060102T090000\r\nSUMMARY:x\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT`)).map((o) => parseObject(o)!);
    const time = (year: number) => {
      const started = performance.now();
      for (const obj of daily) expect(expandEvent({ ...obj }, new Date(year, 5, 1), new Date(year, 5, 8))).toHaveLength(7);
      return performance.now() - started;
    };
    time(2006);
    expect(time(2026)).toBeLessThan(Math.max(time(2006) * 4, 400));
  });
});

describe('an event left out by its text', () => {
  const between = (body: string) => mayOverlap(raw(body), Date.UTC(2026, 9, 1), Date.UTC(2026, 9, 8));
  const event = (lines: string) => `BEGIN:VEVENT\r\nUID:a\r\n${lines}\r\nEND:VEVENT`;

  it('is only one that lies days away', () => {
    expect(between(event('DTSTART:20260901T080000Z\r\nDTEND:20260901T090000Z'))).toBe(false);
    expect(between(event('DTSTART;VALUE=DATE:20270101\r\nDTEND;VALUE=DATE:20270102'))).toBe(false);
    expect(between(event('DTSTART:20260929T080000Z\r\nDTEND:20260929T090000Z'))).toBe(true);
    expect(between(event('DTSTART:20250101T080000Z\r\nDTEND:20270101T090000Z'))).toBe(true);
  });

  it('is never a series, several events, a task, or one whose dates cannot be told', () => {
    const far = 'DTSTART:20200901T080000Z\r\nDTEND:20200901T090000Z';
    expect(between(event(`${far}\r\nRRULE:FREQ=DAILY`))).toBe(true);
    // A line may be broken anywhere, also within a name.
    expect(between(event(`${far}\r\nRR\r\n ULE:FREQ=DAILY`))).toBe(true);
    expect(between(event(`${far}\r\nrdate:20261002T080000Z`))).toBe(true);
    expect(between(`${event(far)}\r\n${event('DTSTART:20261002T080000Z\r\nDTEND:20261002T090000Z')}`)).toBe(true);
    expect(between(event('DTSTART:20200901T080000Z\r\nDURATION:P9999D'))).toBe(true);
    expect(between(event('DTSTART:20200901T080000Z'))).toBe(true);
    expect(between(event('DTSTART;TZID="GMT+01:00":20200901T080000\r\nDTEND;TZID="GMT+01:00":20200901T090000'))).toBe(true);
    expect(between('BEGIN:VTODO\r\nUID:a\r\nDUE:20200901T080000Z\r\nEND:VTODO')).toBe(true);
  });
});
