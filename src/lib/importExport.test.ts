import { describe, expect, it } from 'vitest';
import { mergeObjects, splitIcsFile } from './importExport';

const FILE = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:test
BEGIN:VTIMEZONE
TZID:Custom/Zone
BEGIN:STANDARD
DTSTART:19700101T000000
TZOFFSETFROM:+0300
TZOFFSETTO:+0300
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:a
DTSTART;TZID=Custom/Zone:20261012T090000
SUMMARY:A
RRULE:FREQ=DAILY
END:VEVENT
BEGIN:VEVENT
UID:a
RECURRENCE-ID;TZID=Custom/Zone:20261013T090000
DTSTART;TZID=Custom/Zone:20261013T100000
SUMMARY:A moved
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20261020
SUMMARY:No uid
END:VEVENT
BEGIN:VTODO
UID:t
SUMMARY:Todo
END:VTODO
END:VCALENDAR`.replace(/\n/g, '\r\n');

describe('import/export', () => {
  it('splits a file into one object per UID with its timezones', () => {
    const items = splitIcsFile(FILE);
    expect(items).toHaveLength(3);
    const a = items.find((i) => i.uid === 'a')!;
    expect(a.data.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(a.data).toContain('TZID:Custom/Zone');
    expect(items.find((i) => i.kind === 'task')!.uid).toBe('t');
    // An event without a UID gets one at the app's domain, from what it says (audit BUG-8).
    expect(items.some((i) => /^nouid-[0-9a-z]+@[a-z0-9.-]+$/.test(i.uid))).toBe(true);
  });

  it('splits a file of many objects that share one UID in linear time', () => {
    const event = 'BEGIN:VEVENT\r\nUID:same\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20260101T100000Z\r\nSUMMARY:x\r\nEND:VEVENT\r\n';
    const text = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//t//EN\r\n' + event.repeat(40000) + 'END:VCALENDAR\r\n';
    const started = performance.now();
    const items = splitIcsFile(text);
    expect(items).toHaveLength(1);
    // Copying the group on every add took about 10 s for these 40,000; pushing onto it takes about 1.5 s.
    expect(performance.now() - started).toBeLessThan(6000);
  });

  it('splits thousands of items that say the same and have no UID in linear time', () => {
    const file = `BEGIN:VCALENDAR\nVERSION:2.0\n${'BEGIN:VEVENT\nDTSTART:20261012T090000Z\nSUMMARY:Same\nEND:VEVENT\n'.repeat(4000)}END:VCALENDAR`;
    const started = performance.now();
    const items = splitIcsFile(file);
    expect(new Set(items.map((i) => i.uid)).size).toBe(4000);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('gives no item a time zone of hundreds of kilobytes', () => {
    const zone = `BEGIN:VTIMEZONE\nTZID:Europe/Berlin\nX-FILL:${'x'.repeat(100_000)}\nBEGIN:STANDARD\nDTSTART:19700101T000000\nTZOFFSETFROM:+0100\nTZOFFSETTO:+0100\nEND:STANDARD\nEND:VTIMEZONE\n`;
    const [item] = splitIcsFile(`BEGIN:VCALENDAR\nVERSION:2.0\n${zone}BEGIN:VEVENT\nUID:a\nDTSTART;TZID=Europe/Berlin:20261012T090000\nSUMMARY:A\nEND:VEVENT\nEND:VCALENDAR`);
    // The platform's own takes its place.
    expect(item.data).toMatch(/BEGIN:VTIMEZONE\r\nTZID:Europe\/Berlin/);
    expect(item.data.length).toBeLessThan(20_000);
  });

  it('leaves out of a file from elsewhere what only the user may ask for', () => {
    const file = 'BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:a\nDTSTART:20261012T090000Z\nX-DAYBOOK-PERSISTENT:TRUE\nX-PATRYKPRO-HIDDEN:TRUE\nX-DAYBOOK-TRAVEL:20\nEND:VEVENT\nEND:VCALENDAR';
    expect(splitIcsFile(file, { foreign: true })[0].data).not.toMatch(/PERSISTENT|HIDDEN/);
    expect(splitIcsFile(file, { foreign: true })[0].data).toMatch(/X-DAYBOOK-TRAVEL:20/);
    // A backup of the user's own keeps them.
    expect(splitIcsFile(file)[0].data).toMatch(/PERSISTENT:TRUE[\s\S]*HIDDEN:TRUE/);
  });

  it('takes in every calendar of a file that holds several (audit 2026-12-21)', () => {
    const cal = (uid: string, extra = '') => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20260105T100000Z\r\n${extra}SUMMARY:${uid}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
    const items = splitIcsFile(cal('one') + cal('two') + cal('one', 'RECURRENCE-ID:20260112T100000Z\r\n'));
    expect(items.map((i) => i.uid)).toEqual(['one', 'two']);
    expect(items[0].data.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  });

  it('merges objects and de-duplicates timezones', () => {
    const items = splitIcsFile(FILE);
    const merged = mergeObjects(
      items.map((i) => ({ url: i.uid, etag: '', calendarId: 'c', data: i.data })),
      'My cal',
    );
    expect(merged.match(/BEGIN:VTIMEZONE/g)).toHaveLength(1);
    expect(merged.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(merged).toContain('X-WR-CALNAME:My cal');
  });
});

describe('items without a UID (audit BUG-8)', () => {
  const item = (summary: string, start = '20261110T150000Z') => `BEGIN:VEVENT\r\nDTSTART:${start}\r\nDTEND:20261110T160000Z\r\nSUMMARY:${summary}\r\nEND:VEVENT\r\n`;
  const file = (...items: string[]) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\n${items.join('')}END:VCALENDAR\r\n`;

  it('get the same UID each time the file is read', () => {
    const feed = file(item('No UID game'));
    const [a] = splitIcsFile(feed);
    const [b] = splitIcsFile(feed);
    expect(a.uid).toBe(b.uid);
    expect(a.uid).toMatch(/^nouid-.+@daybook\.ncbudd\.org$/);
    expect(a.data).toContain(`UID:${a.uid}`);
  });

  it('get different UIDs when they say different things, or the same thing twice', () => {
    const items = splitIcsFile(file(item('Game 1'), item('Game 2'), item('Game 1', '20261111T150000Z'), item('Game 1')));
    expect(items).toHaveLength(4);
    expect(new Set(items.map((i) => i.uid)).size).toBe(4);
    expect(items[3].uid).toBe(items[0].uid.replace('@', '-2@'));
  });
});
