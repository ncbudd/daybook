import { describe, expect, it } from 'vitest';
import { itemDifferences } from './itemDifferences';

const event = (lines = '', more = '') => `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:a
DTSTART:20261012T090000Z
DTEND:20261012T100000Z
SUMMARY:Lunch
DESCRIPTION:Bring the keys
${lines}BEGIN:VALARM
ACTION:DISPLAY
TRIGGER:-PT10M
END:VALARM
END:VEVENT
${more}END:VCALENDAR`.replace(/\n/g, '\r\n');

describe('what differs between two versions of an item', () => {
  it('names the parts the cards do not show', () => {
    const a = event('RRULE:FREQ=WEEKLY\n');
    expect(itemDifferences(a, a)).toEqual([]);
    expect(itemDifferences(a, a.replace('T100000Z', 'T113000Z'))).toEqual(['end']);
    expect(itemDifferences(a, a.replace('Bring the keys', 'Bring nothing').replace('WEEKLY', 'DAILY'))).toEqual(['repeat', 'notes']);
    expect(itemDifferences(a, a.replace('-PT10M', '-PT1H'))).toEqual(['reminders']);
    expect(itemDifferences(a, event('RRULE:FREQ=WEEKLY\nEXDATE:20261019T090000Z\n'))).toEqual(['skipped dates']);
    const moved = 'BEGIN:VEVENT\nUID:a\nRECURRENCE-ID:20261019T090000Z\nDTSTART:20261019T110000Z\nSUMMARY:Lunch\nEND:VEVENT\n';
    expect(itemDifferences(a, event('RRULE:FREQ=WEEKLY\n', moved))).toEqual(['dates changed on their own']);
  });

  it('leaves out what is on the cards, bookkeeping, and text it cannot read', () => {
    const a = event();
    expect(itemDifferences(a, a.replace('SUMMARY:Lunch', 'SUMMARY:Dinner\r\nLOCATION:Home\r\nSEQUENCE:4\r\nDTSTAMP:20261001T000000Z'))).toEqual([]);
    expect(itemDifferences(a, a.replace('TRIGGER:-PT10M', 'TRIGGER:-PT10M\r\nACKNOWLEDGED:20261012T085000Z'))).toEqual([]);
    expect(itemDifferences(a, 'nonsense')).toEqual([]);
  });
});
