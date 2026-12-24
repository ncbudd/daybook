import { describe, expect, it } from 'vitest';
import { deleteEvent, eventDataFor, expandEvent, respondToEvent, updateEvent } from './events';
import { parseObject } from './parse';
import type { EditScope } from './types';

// Invited to some dates of a series only: the object holds those dates (RECURRENCE-ID), without the series.
let n = 0;
const parse = (data: string) => parseObject({ url: 'https://x.test/cal/a.ics', etag: `"${n++}"`, calendarId: 'cal', data: data.replace(/\r?\n/g, '\r\n') })!;
const one = (day: number, summary: string) => `BEGIN:VEVENT
UID:s
RECURRENCE-ID:202610${day}T080000Z
DTSTART:202610${day}T080000Z
DTEND:202610${day}T090000Z
SUMMARY:${summary}
ORGANIZER:mailto:anna@example.com
ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:me@example.com
END:VEVENT
`;
const THREE = parse(`BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:test\n${one(12, 'First')}${one(19, 'Second')}${one(26, 'Third')}END:VCALENDAR`);
const ME = new Set(['me@example.com']);
const shown = (obj: ReturnType<typeof parse>) => expandEvent(obj, new Date(2026, 9, 1), new Date(2026, 10, 1), ME);
const second = shown(THREE)[1];
const after = (ops: { type: string; data?: string }[]) => shown(parse(ops[0].data!));

describe('single dates without their series', () => {
  it('opens the date that was tapped', () => {
    expect(shown(THREE).map((o) => eventDataFor(THREE, o).title)).toEqual(['First', 'Second', 'Third']);
  });

  it('changes that date alone', () => {
    const ops = updateEvent(THREE, second, { ...eventDataFor(THREE, second), title: 'Moved' }, 'single');
    expect(after(ops as never).map((o) => o.title)).toEqual(['First', 'Moved', 'Third']);
  });

  it.each<[EditScope, string[] | undefined]>([
    ['single', ['First', 'Third']],
    ['future', ['First']],
    ['all', undefined],
  ])('deletes %s', (scope, left) => {
    const ops = deleteEvent(THREE, second, scope);
    expect(ops).toHaveLength(1);
    if (!left) expect(ops[0].type).toBe('delete');
    else expect(after(ops as never).map((o) => o.title)).toEqual(left);
  });

  it('deletes the object with its last date', () => {
    const only = parse(`BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:test\n${one(12, 'First')}END:VCALENDAR`);
    expect(deleteEvent(only, shown(only)[0], 'single')[0].type).toBe('delete');
  });

  it('answers that date alone, or all of them', () => {
    expect(after(respondToEvent(THREE, second, ME, 'ACCEPTED', 'single') as never).map((o) => o.selfStatus)).toEqual(['NEEDS-ACTION', 'ACCEPTED', 'NEEDS-ACTION']);
    expect(after(respondToEvent(THREE, second, ME, 'ACCEPTED', 'all') as never).map((o) => o.selfStatus)).toEqual(['ACCEPTED', 'ACCEPTED', 'ACCEPTED']);
  });
});
