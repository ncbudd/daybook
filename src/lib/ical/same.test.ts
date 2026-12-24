import { describe, expect, it } from 'vitest';
import { createEventIcs } from './events';
import { isWhatWasSent, saysTheSame } from './same';
import { createTaskIcs, emptyTask } from './tasks';

const event = createEventIcs({
  uid: 'a',
  title: 'Dinner with Sam and a title long enough that the line it is on has to be folded somewhere',
  description: '',
  location: '',
  start: new Date(2026, 10, 12, 9, 0),
  end: new Date(2026, 10, 12, 10, 0),
  allDay: false,
  timezone: 'America/New_York',
  alarms: [15],
  busy: true,
  attendees: [
    { email: 'sam@example.org', status: 'NEEDS-ACTION' },
    { email: 'alex@example.org', status: 'ACCEPTED' },
  ],
  categories: [],
});

/** As servers give an item back: no zone they know, lines unfolded, properties and stamps of their own. */
const reworded = (data: string) =>
  data
    .replace(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE\r\n/, '')
    .replace(/\r\n /g, '')
    .replace(/^DTSTAMP:.*$/m, 'DTSTAMP:20270101T000000Z')
    .replace(/^SUMMARY:.*\r\n/m, '')
    .replace('END:VEVENT', `${/^SUMMARY:.*$/m.exec(data.replace(/\r\n /g, ''))![0]}\r\nX-SERVER-NOTE:1\r\nEND:VEVENT`);

describe('isWhatWasSent', () => {
  it('knows what was sent in the words of the server', () => {
    expect(reworded(event)).not.toBe(event);
    expect(isWhatWasSent(event, reworded(event))).toBe(true);
  });

  it('tells another title, and another answer to an invitation, from what was sent', () => {
    expect(isWhatWasSent(event, reworded(event).replace('SUMMARY:Dinner', 'SUMMARY:Lunch'))).toBe(false);
    const answered = event.replace('PARTSTAT=NEEDS-ACTION', 'PARTSTAT=DECLINED');
    expect(answered).not.toBe(event);
    // An Undo does not care who else answered; a change that is not sent again has to.
    expect(saysTheSame(answered, event)).toBe(true);
    expect(isWhatWasSent(answered, event)).toBe(false);
  });

  it("tells a task that carries another note of Daybook's from what was sent", () => {
    const task = createTaskIcs(emptyTask({ uid: 't', title: 'Rent', due: new Date(2026, 10, 5) }));
    expect(isWhatWasSent(task, task.replace('END:VTODO', 'X-DAYBOOK-MOVED-TO;VALUE=DATE:20261105\r\nEND:VTODO'))).toBe(false);
  });
});
