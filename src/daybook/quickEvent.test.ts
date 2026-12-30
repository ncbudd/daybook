import { describe, expect, it } from 'vitest';
import { parseDateOnly, parseQuickEvent } from './quickEvent';

// Wednesday, November 4th 2026, 10:15 in the morning.
const NOW = new Date(2026, 10, 4, 10, 15);
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo, d, h, mi);
const p = (s: string) => parseQuickEvent(s, NOW);

describe('quick event', () => {
  it('reads a weekday, a time and a place', () => {
    expect(p('Lunch with Alex fri 12:30 at Panera')).toEqual({ title: 'Lunch with Alex', start: at(2026, 10, 6, 12, 30), end: at(2026, 10, 6, 13, 30), allDay: false, location: 'Panera', understood: true });
  });

  it('reads times typed without a colon, when am or pm is with them', () => {
    expect(p('Lunch fri 1230pm at Panera')).toMatchObject({ title: 'Lunch', start: at(2026, 10, 6, 12, 30), allDay: false, location: 'Panera' });
    expect(p('Dentist tomorrow 915 am')).toMatchObject({ title: 'Dentist', start: at(2026, 10, 5, 9, 15) });
    expect(p('Class tomorrow 1130am-1pm')).toMatchObject({ title: 'Class', start: at(2026, 10, 5, 11, 30), end: at(2026, 10, 5, 13, 0) });
    expect(p('Class tomorrow 1130 to 115pm')).toMatchObject({ title: 'Class', start: at(2026, 10, 5, 11, 30), end: at(2026, 10, 5, 13, 15) });
    // No clock shows these, and a number alone can be anything.
    expect(p('Room 1375pm tomorrow')).toMatchObject({ title: 'Room 1375pm', allDay: true });
    expect(p('Flight 1230 tomorrow')).toMatchObject({ title: 'Flight 1230', allDay: true });
    expect(p('Party dec 31 2026 9pm')).toMatchObject({ title: 'Party', start: at(2026, 11, 31, 21, 0) });
  });

  it('reads a range with am/pm on the end only, and an @ place', () => {
    const e = p('Dentist tomorrow 3-4:15pm @ 456 Oak Ave');
    expect(e.title).toBe('Dentist');
    expect(e.start).toEqual(at(2026, 10, 5, 15, 0));
    expect(e.end).toEqual(at(2026, 10, 5, 16, 15));
    expect(e.location).toBe('456 Oak Ave');
  });

  it('moves a date range that names Feb 29 to the next leap year instead of rolling into March', () => {
    // 2026 has no Feb 29: the range is Feb 28 - Feb 29 of 2028, an all-day event ending on the 29th (exclusive end Mar 1).
    expect(p('Conference feb 28-29')).toMatchObject({ title: 'Conference', start: at(2028, 1, 28), end: at(2028, 2, 1), allDay: true });
    expect(p('Conference feb 28 - feb 29')).toMatchObject({ start: at(2028, 1, 28), end: at(2028, 2, 1), allDay: true });
  });

  it('makes all-day events from dates without a time, and date ranges', () => {
    expect(p('Trip to Florida nov 20-23')).toMatchObject({ title: 'Trip to Florida', start: at(2026, 10, 20), end: at(2026, 10, 24), allDay: true });
    expect(p('Mom birthday dec 3')).toMatchObject({ title: 'Mom birthday', start: at(2026, 11, 3), end: at(2026, 11, 4), allDay: true });
  });

  it('reads US dates month first, and rolls a past date to next year', () => {
    expect(p('Haircut 11/12 2pm').start).toEqual(at(2026, 10, 12, 14, 0));
    expect(p('Taxes 4/15').start).toEqual(at(2027, 3, 15));
    expect(p('Party 12 dec').start).toEqual(at(2026, 11, 12));
  });

  it('reads a day of the month alone as the next time that day comes', () => {
    expect(p('Dentist appoint the 23rd at 1pm at pinewood dentistry')).toEqual({
      title: 'Dentist appoint',
      start: at(2026, 10, 23, 13, 0),
      end: at(2026, 10, 23, 14, 0),
      allDay: false,
      location: 'pinewood dentistry',
      understood: true,
    });
    // Already past this month: next month. Today counts.
    expect(p('Rent on the 1st').start).toEqual(at(2026, 11, 1));
    expect(p('Pay bill 4th').start).toEqual(at(2026, 10, 4));
    expect(p('Call the 23 at 9am').start).toEqual(at(2026, 10, 23, 9, 0));
    // A month too short for it is skipped.
    expect(parseQuickEvent('Review the 31st', new Date(2026, 10, 4)).start).toEqual(at(2026, 11, 31));
    // With a month, as before, and "the 23rd of december".
    expect(p('Party the 23rd of december').start).toEqual(at(2026, 11, 23));
    // As speech input writes it: "1 p.m.", "10:30 a.m.".
    expect(p('Dentist appointment the 23rd at 1 p.m. at Pinewood Dentistry')).toMatchObject({ title: 'Dentist appointment', start: at(2026, 10, 23, 13, 0), location: 'Pinewood Dentistry' });
    expect(p('Call mom tomorrow at 10:30 a.m.').start).toEqual(at(2026, 10, 5, 10, 30));
    // A plain number is not a day: "Buy 2 tickets" keeps its number.
    expect(p('Buy 2 tickets tomorrow').title).toBe('Buy 2 tickets');
  });

  it('keeps numbers in a place name as part of the place, not a date or time', () => {
    expect(p('Dentist the 23rd at 1pm at 5th Street Dental')).toMatchObject({ title: 'Dentist', start: at(2026, 10, 23, 13, 0), location: '5th Street Dental' });
    expect(p('Lunch at 5th Street Cafe at noon')).toMatchObject({ title: 'Lunch', start: at(2026, 10, 4, 12, 0), location: '5th Street Cafe' });
    expect(p('Coffee tomorrow 9am at 21 Main St')).toMatchObject({ title: 'Coffee', start: at(2026, 10, 5, 9, 0), location: '21 Main St' });
    expect(p('Dinner fri 7pm at 456 Oak Ave')).toMatchObject({ title: 'Dinner', start: at(2026, 10, 6, 19, 0), location: '456 Oak Ave' });
    expect(p('Brunch at Sun Valley Diner sat 11am')).toMatchObject({ title: 'Brunch', start: at(2026, 10, 7, 11, 0), location: 'Sun Valley Diner' });
    expect(p('Party the 23rd at The 23rd Street Diner')).toMatchObject({ start: at(2026, 10, 23), allDay: true, location: 'The 23rd Street Diner' });
    expect(p('Shopping on the 23rd at 5 May Plaza')).toMatchObject({ title: 'Shopping', start: at(2026, 10, 23), location: '5 May Plaza' });
    expect(p('Pickup at 3 tomorrow')).toMatchObject({ title: 'Pickup', start: at(2026, 10, 5, 15, 0), location: '' });
    expect(p('Concert sat 8pm @ Studio 54')).toMatchObject({ title: 'Concert', start: at(2026, 10, 7, 20, 0), location: 'Studio 54' });
  });

  it('reads lengths and guesses business hours for bare hours', () => {
    expect(p('Standup 9am for 15m')).toMatchObject({ start: at(2026, 10, 5, 9, 0), end: at(2026, 10, 5, 9, 15) });
    expect(p('Call Bob at 3')).toMatchObject({ title: 'Call Bob', start: at(2026, 10, 4, 15, 0) });
    expect(p('Gym 18:30 for 1.5h').end).toEqual(at(2026, 10, 4, 20, 0));
    expect(p('Lunch noon').start).toEqual(at(2026, 10, 4, 12, 0));
  });

  it('takes a time that has passed today as tomorrow', () => {
    expect(p('Breakfast 8am').start).toEqual(at(2026, 10, 5, 8, 0));
  });

  it('keeps a title with no date or time, starting at the next hour', () => {
    const e = p('Think about the garden');
    expect(e).toMatchObject({ title: 'Think about the garden', understood: false, allDay: false, start: at(2026, 10, 4, 11, 0), end: at(2026, 10, 4, 12, 0) });
  });

  it('does not take numbers in a title for times', () => {
    expect(p('Read chapter 12 tomorrow').title).toBe('Read chapter 12');
    expect(p('Read chapter 12 tomorrow').allDay).toBe(true);
  });

  it('same weekday as today means next week', () => {
    expect(p('Team sync wed 2pm').start).toEqual(at(2026, 10, 11, 14, 0));
  });

  it('keeps a start before noon when the end is after it', () => {
    expect(p('Lunch tomorrow 11-1pm')).toMatchObject({ start: at(2026, 10, 5, 11, 0), end: at(2026, 10, 5, 13, 0) });
    expect(p('Meeting tomorrow 11-12pm')).toMatchObject({ start: at(2026, 10, 5, 11, 0), end: at(2026, 10, 5, 12, 0) });
    expect(p('Call tomorrow 11:30-1pm').start).toEqual(at(2026, 10, 5, 11, 30));
    expect(p('Call tomorrow 3-4pm').start).toEqual(at(2026, 10, 5, 15, 0));
  });

  it('ends an overnight range at its time the next day', () => {
    expect(p('Party fri 10pm-1am')).toMatchObject({ start: at(2026, 10, 6, 22, 0), end: at(2026, 10, 7, 1, 0) });
    expect(p('Maintenance tomorrow 12-1am')).toMatchObject({ start: at(2026, 10, 5, 0, 0), end: at(2026, 10, 5, 1, 0) });
    expect(p('Late shift tomorrow 11-12am')).toMatchObject({ start: at(2026, 10, 5, 23, 0), end: at(2026, 10, 6, 0, 0) });
    expect(p('Quick check tomorrow 12-12:30am')).toMatchObject({ start: at(2026, 10, 5, 0, 0), end: at(2026, 10, 5, 0, 30) });
    expect(p('Late party tomorrow 11-1am')).toMatchObject({ start: at(2026, 10, 5, 23, 0), end: at(2026, 10, 6, 1, 0) });
  });

  it('reads a bare hour tonight as the evening', () => {
    expect(p('Dinner tonight at 8').start).toEqual(at(2026, 10, 4, 20, 0));
    expect(p('Dinner at 8 tonight').start).toEqual(at(2026, 10, 4, 20, 0));
  });

  it('reads lines it got wrong before (audit BUG-10)', () => {
    // "@" before a time is the time, not a place.
    expect(p('Meeting @ 3pm')).toMatchObject({ title: 'Meeting', start: at(2026, 10, 4, 15), end: at(2026, 10, 4, 16), location: '' });
    expect(p('Call @ 4:30')).toMatchObject({ title: 'Call', start: at(2026, 10, 4, 16, 30), location: '' });
    // A word that starts like a month is not one.
    expect(p('Decorate 3 rooms')).toMatchObject({ title: 'Decorate 3 rooms', understood: false });
    expect(p('Mark 12 essays')).toMatchObject({ title: 'Mark 12 essays', understood: false });
    expect(p('Dinner december 3')).toMatchObject({ title: 'Dinner', start: at(2026, 11, 3), allDay: true });
    expect(p('Party sept 5')).toMatchObject({ title: 'Party', start: at(2027, 8, 5), allDay: true });
    // A bare hour ending the line after a day.
    expect(p('Brunch sunday 11')).toMatchObject({ title: 'Brunch', start: at(2026, 10, 8, 11), allDay: false });
    expect(p('Party next friday 8')).toMatchObject({ title: 'Party', start: at(2026, 10, 6, 8), allDay: false });
    expect(p('Dinner tonight 8')).toMatchObject({ title: 'Dinner', start: at(2026, 10, 4, 20) });
    expect(p('Call tomorrow 3:30')).toMatchObject({ title: 'Call', start: at(2026, 10, 5, 15, 30) });
    // ...but not a number that goes on into the title.
    expect(p('Meet sunday 3 friends')).toMatchObject({ title: 'Meet 3 friends', start: at(2026, 10, 8), allDay: true });
    // "-12" after an evening start is midnight.
    expect(p('Dinner 8pm-12')).toMatchObject({ start: at(2026, 10, 4, 20), end: at(2026, 10, 5, 0) });
    // A range across months, and across the year.
    expect(p('Trip dec 30-jan 2')).toMatchObject({ title: 'Trip', start: at(2026, 11, 30), end: at(2027, 0, 3), allDay: true });
    expect(p('Trip nov 28-dec 2')).toMatchObject({ start: at(2026, 10, 28), end: at(2026, 11, 3), allDay: true });
  });

  it('ends a range at the next time its bare hour comes, and keeps the days of a date range (audit 2026-12-21)', () => {
    expect(p('Party fri 10pm-2')).toMatchObject({ start: at(2026, 10, 6, 22), end: at(2026, 10, 7, 2) });
    expect(p('Run fri 6am-7')).toMatchObject({ start: at(2026, 10, 6, 6), end: at(2026, 10, 6, 7) });
    expect(p('Work fri 9-5')).toMatchObject({ start: at(2026, 10, 6, 9), end: at(2026, 10, 6, 17) });
    expect(p('Fair dec 1-3 9am-5pm')).toMatchObject({ title: 'Fair', start: at(2026, 11, 1, 9), end: at(2026, 11, 3, 17), allDay: false });
    expect(p('Fair dec 1-3 9am')).toMatchObject({ start: at(2026, 11, 1, 9), end: at(2026, 11, 3, 10) });
  });

  it('does not roll impossible dates into the next month', () => {
    expect(p('Party feb 30').understood).toBe(false);
    expect(p('Meet 2/30').understood).toBe(false);
    expect(p('Leap feb 29').start.getDate()).toBe(29);
  });
});

describe('a bare hour with a place or a month after it', () => {
  it('is the time', () => {
    expect(p('Lunch at 3 at Panera')).toMatchObject({ title: 'Lunch', start: at(2026, 10, 4, 15), location: 'Panera', understood: true });
    expect(p('Lunch fri at 9 at 456 Oak Ave')).toMatchObject({ title: 'Lunch', start: at(2026, 10, 6, 9), location: '456 Oak Ave' });
    expect(p('Review at 9 jan 2')).toMatchObject({ title: 'Review', start: at(2027, 0, 2, 9), allDay: false });
    // Still a place where a name follows.
    expect(p('Lunch fri at 5 May Plaza')).toMatchObject({ location: '5 May Plaza' });
  });
});

describe('a date, a time or a length after an @ place', () => {
  it('is read as one, and the place is the words before it', () => {
    expect(p('Lunch @ Panera tomorrow 3pm')).toMatchObject({ title: 'Lunch', start: at(2026, 10, 5, 15), location: 'Panera', understood: true });
    expect(p('Lunch @Pier 39 fri at noon for 2h')).toMatchObject({ title: 'Lunch', start: at(2026, 10, 6, 12), end: at(2026, 10, 6, 14), location: 'Pier 39' });
    expect(p('Lunch tomorrow @ 456 Oak Ave 3-4:15pm')).toMatchObject({ start: at(2026, 10, 5, 15), end: at(2026, 10, 5, 16, 15), location: '456 Oak Ave' });
    expect(p('Lunch 3pm @ Panera nov 12')).toMatchObject({ start: at(2026, 10, 12, 15), location: 'Panera' });
    expect(p('Lunch fri 1pm @ Panera for 2h')).toMatchObject({ end: at(2026, 10, 6, 15), location: 'Panera' });
  });

  it('stays part of the name where the line has one already, or where it is none', () => {
    expect(p('Concert sat 8pm @ Club Friday')).toMatchObject({ start: at(2026, 10, 7, 20), location: 'Club Friday' });
    expect(p('Concert sat 8pm @ Studio 54')).toMatchObject({ start: at(2026, 10, 7, 20), location: 'Studio 54' });
    expect(p('Review fri @ Room 3a')).toMatchObject({ start: at(2026, 10, 6), allDay: true, location: 'Room 3a' });
    expect(p('Coffee 9am @ Cafe 5th')).toMatchObject({ location: 'Cafe 5th' });
    expect(p('Lunch fri @ Sunday Market')).toMatchObject({ start: at(2026, 10, 6), location: 'Sunday Market' });
  });

  it.each([
    ['Lunch 3pm @ Ruby Tuesday', at(2026, 10, 4, 15), 'Ruby Tuesday'],
    ['Lunch 3pm @ ruby tuesday', at(2026, 10, 4, 15), 'ruby tuesday'],
    ['Lunch 3pm @ Bar on 5th', at(2026, 10, 4, 15), 'Bar on 5th'],
    ['Lunch tomorrow @ High Noon', at(2026, 10, 5), 'High Noon'],
    ['Lunch 3pm @ Club on the 9', at(2026, 10, 4, 15), 'Club on the 9'],
    ["Lunch 3pm @ Joe's 9/11", at(2026, 10, 4, 15), "Joe's 9/11"],
    ['Lunch @ Room 3a tomorrow', at(2026, 10, 5), 'Room 3a'],
    ['Lunch @ Bar on 5th tomorrow 3pm', at(2026, 10, 5, 15), 'Bar on 5th'],
    ['Lunch 3pm @ Ruby Tuesday tomorrow', at(2026, 10, 5, 15), 'Ruby Tuesday'],
  ])('leaves the end of a name to the place: %s', (line, start, location) => {
    expect(p(line)).toMatchObject({ title: 'Lunch', start, location });
  });

  it.each([
    ['Lunch 3pm @ Panera friday', at(2026, 10, 6, 15)],
    ['Lunch 3pm @ Panera on Friday', at(2026, 10, 6, 15)],
    ['Lunch 3pm @ Panera next Friday', at(2026, 10, 6, 15)],
    ['Lunch 3pm @ Panera Fri', at(2026, 10, 6, 15)],
    ['Lunch 3pm @ Panera on the 5th', at(2026, 10, 5, 15)],
    ['Lunch 3pm @ Panera on 11/12', at(2026, 10, 12, 15)],
    ['Lunch tomorrow @ Panera at noon', at(2026, 10, 5, 12)],
    ['Lunch @ Panera Friday', at(2026, 10, 6)],
    ['Lunch @ Panera 5th of december', at(2026, 11, 5)],
    ['Lunch @ Panera 3p to 4p tomorrow', at(2026, 10, 5, 15)],
  ])('still reads what is no name as the date or the time: %s', (line, start) => {
    expect(p(line)).toMatchObject({ title: 'Lunch', start, location: 'Panera' });
  });
});

describe('web addresses and place option', () => {
  it('takes an http or https address out of the title into url before dates and places are read', () => {
    expect(p('Dentist fri 3pm https://example.com/x')).toMatchObject({
      title: 'Dentist',
      start: at(2026, 10, 6, 15),
      url: 'https://example.com/x',
    });
    expect(p('Call fri 3pm http://example.com/room/12:30/4pm')).toMatchObject({
      title: 'Call',
      start: at(2026, 10, 6, 15),
      url: 'http://example.com/room/12:30/4pm',
    });
    // Digits inside the URL must not be read as a time or date.
    expect(p('Read notes https://example.com/2026/11/12/14:30')).toMatchObject({
      title: 'Read notes',
      url: 'https://example.com/2026/11/12/14:30',
      understood: false,
    });
    expect(p('Meeting at the cafe https://example.com/map fri 3pm')).toMatchObject({
      title: 'Meeting',
      location: 'the cafe',
      start: at(2026, 10, 6, 15),
      url: 'https://example.com/map',
    });
  });

  it('leaves addresses refused by externalLink in the title', () => {
    for (const bad of ['javascript:alert(1)', 'ftp://example.com/file', 'https://user:pass@example.com/x']) {
      const e = p(`Check ${bad} fri 3pm`);
      expect(e.url).toBeUndefined();
      expect(e.title).toBe(`Check ${bad}`);
      expect(e.start).toEqual(at(2026, 10, 6, 15));
    }
    expect(parseDateOnly('nov 20 https://example.com/x', NOW)).toBeNull();
  });

  it('keeps places in the title when place reading is switched off', () => {
    const noPlaces = (s: string) => parseQuickEvent(s, NOW, 60, undefined, { places: false, urls: false });
    expect(noPlaces('Pick up bread at the cafe nov 12')).toMatchObject({
      title: 'Pick up bread at the cafe',
      start: at(2026, 10, 12),
      allDay: true,
      location: '',
      understood: true,
    });
    expect(noPlaces('Pick up bread @ the cafe 3pm')).toMatchObject({
      title: 'Pick up bread @ the cafe',
      start: at(2026, 10, 4, 15),
      allDay: false,
      location: '',
      understood: true,
    });
    expect(noPlaces('Pick up bread at the cafe')).toMatchObject({
      title: 'Pick up bread at the cafe',
      location: '',
      understood: false,
    });
  });
});
