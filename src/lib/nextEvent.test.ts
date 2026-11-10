import { describe, expect, it } from 'vitest';
import { translate } from '@/i18n';
import type { Occurrence } from './ical/types';
import { countdownText, nextEventLabel, pickNextEvent } from './nextEvent';

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
const NOW = new Date(2026, 10, 4, 10, 0, 20);
const min = (n: number) => new Date(NOW.getTime() + n * 60000);

function occ(over: Partial<Occurrence> & { title: string; start: Date }): Occurrence {
  return {
    key: over.title,
    objectUrl: '',
    calendarId: 'c',
    uid: over.title,
    location: '',
    description: '',
    end: new Date(over.start.getTime() + 3600000),
    allDay: false,
    busy: true,
    isRecurring: false,
    isException: false,
    alarms: [],
    floating: false,
    ...over,
  } as Occurrence;
}

describe('countdownText', () => {
  it('says now, minutes, hours and both', () => {
    expect(countdownText(min(0), NOW, t)).toBe('now');
    expect(countdownText(min(-5), NOW, t)).toBe('now');
    expect(countdownText(min(25), NOW, t)).toBe('in 25 min');
    expect(countdownText(new Date(NOW.getTime() + 25 * 60000 - 20000), NOW, t)).toBe('in 25 min');
    expect(countdownText(min(59), NOW, t)).toBe('in 59 min');
    expect(countdownText(min(60), NOW, t)).toBe('in 1 h');
    expect(countdownText(min(65), NOW, t)).toBe('in 1 h 5 min');
    expect(countdownText(min(180), NOW, t)).toBe('in 3 h');
  });

  it('rounds a part of a minute up, so it never says "now" early', () => {
    expect(countdownText(new Date(NOW.getTime() + 1000), NOW, t)).toBe('in 1 min');
  });
});

describe('pickNextEvent', () => {
  it('takes the earliest timed event that has not ended', () => {
    const list = [occ({ title: 'Later', start: min(90) }), occ({ title: 'Soon', start: min(20) }), occ({ title: 'Over', start: min(-120) })];
    expect(pickNextEvent(list, NOW)?.title).toBe('Soon');
  });

  it('counts an event under way, until it ends', () => {
    expect(pickNextEvent([occ({ title: 'On', start: min(-10) })], NOW)?.title).toBe('On');
    expect(pickNextEvent([occ({ title: 'Done', start: min(-70) })], NOW)).toBeNull();
  });

  it('skips all-day, cancelled and declined events, and those beyond six hours', () => {
    const list = [
      occ({ title: 'Day', start: min(10), allDay: true }),
      occ({ title: 'Off', start: min(10), status: 'CANCELLED' }),
      occ({ title: 'No', start: min(10), selfStatus: 'DECLINED' }),
      occ({ title: 'Far', start: min(7 * 60) }),
    ];
    expect(pickNextEvent(list, NOW)).toBeNull();
    expect(pickNextEvent([occ({ title: 'Edge', start: min(360) })], NOW)?.title).toBe('Edge');
  });
});

describe('nextEventLabel', () => {
  it('reads "Dentist in 25 min"', () => {
    expect(nextEventLabel([occ({ title: 'Dentist', start: min(25) })], NOW, t)?.text).toBe('Dentist in 25 min');
  });

  it('does not give the name of a hidden event away', () => {
    const label = nextEventLabel([occ({ title: 'Surprise party for Ola', start: min(25), hidden: true })], NOW, t);
    expect(label?.text).toBe('Hidden event in 25 min');
    expect(label?.text).not.toContain('Surprise');
  });

  it('is null with nothing coming up', () => {
    expect(nextEventLabel([], NOW, t)).toBeNull();
  });
});
