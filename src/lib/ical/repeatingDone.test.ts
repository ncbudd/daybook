// Done on a notification completes a repeating task on the server without the app: Android works out the
// next date itself (reminders/TaskRepeat.java). Both read the same cases, android/app/src/test/resources/
// repeating-done.json, so the phone and the app never disagree about it. After a change to setTaskCompleted:
// UPDATE_REPEATING_DONE=1 npx vitest run src/lib/ical/repeatingDone.test.ts writes what it does now.
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseObject } from './parse';
import { setTaskCompleted } from './tasks';

interface Case {
  name: string;
  /** The device's zone. */
  tz: string;
  now: string;
  /** The task's own lines, besides UID and SUMMARY. */
  task: string[];
  /** Its dates and rule afterwards; none when the last date was done and the task is completed. */
  next?: string[];
  /** Android leaves it to the app. */
  app?: true;
}

const FILE = new URL('../../../android/app/src/test/resources/repeating-done.json', import.meta.url);
const cases = JSON.parse(readFileSync(FILE, 'utf8')) as Case[];
const DATES = /^(DUE|DTSTART|RRULE|EXDATE|X-DAYBOOK-(MOVED-TO|RULE-DUE|RULE-DTSTART))[;:]/;

function nextOf({ tz, now, task }: Case): string[] | undefined {
  process.env.TZ = tz;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
  const data = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:t1', 'SUMMARY:Water the plants', ...task, 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n');
  const obj = parseObject({ url: 'https://x.test/t/1.ics', etag: `"${tz} ${now} ${task.join()}"`, calendarId: 't', data })!;
  const lines = setTaskCompleted(obj, true).replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const own = lines.slice(lines.indexOf('BEGIN:VTODO'), lines.indexOf('END:VTODO'));
  return own.includes('STATUS:COMPLETED') ? undefined : own.filter((line) => DATES.test(line)).sort();
}

const zone = process.env.TZ;
afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = zone;
});

describe('the next date of a repeating task, as Android works it out', () => {
  if (process.env.UPDATE_REPEATING_DONE) {
    it('is written down', () => {
      const out = cases.map((c) => {
        const { next: _, ...rest } = c;
        const next = nextOf(c);
        return next ? { ...rest, next } : rest;
      });
      writeFileSync(FILE, `[\n${out.map((c) => `  ${JSON.stringify(c)}`).join(',\n')}\n]\n`);
    });
  } else {
    it.each(cases.map((c) => [c.name, c] as const))('%s', (_, c) => expect(nextOf(c)).toEqual(c.next));
  }
});
