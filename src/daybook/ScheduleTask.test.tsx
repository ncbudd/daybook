// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { ScheduleTask } from './ScheduleTask';

const cal: Calendar = { id: 'local|work', accountId: 'local', remoteId: 'work', name: 'Work', color: '#1d6cd6', components: ['VEVENT'], readOnly: false, visible: true, order: 0 };

// Monday 9 November 2026, 8:00 AM; working hours 9 AM to 5 PM.
const NOW = new Date(2026, 10, 9, 8, 0);
const stamp = (d: number, hh: number, mm = 0) => `202611${String(d).padStart(2, '0')}T${String(hh).padStart(2, '0')}${String(mm).padStart(2, '0')}00`;
const event = (i: number, d: number, h1: number, h2: number, extra: string[] = []) => ({
  url: `e${i}.ics`,
  etag: '1',
  calendarId: cal.id,
  data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:e${i}`, 'SUMMARY:Meeting', `DTSTART:${stamp(d, h1)}`, `DTEND:${stamp(d, h2)}`, ...extra, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'),
});

let root: Root | null = null;

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  useSettings.setState({ language: 'en', dayStartHour: 9, dayEndHour: 17, timeFormat: '12h' });
});
afterEach(() => {
  vi.useRealTimers();
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
  useData.setState({ calendars: [], objects: {} });
});

function show(events: ReturnType<typeof event>[], onPick = vi.fn()) {
  useData.setState({ calendars: [cal], objects: { [cal.id]: Object.fromEntries(events.map((e) => [e.url, e])) } });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root!.render(h(ScheduleTask, { onPick })));
  return onPick;
}
const click = (el: Element) => flushSync(() => (el as HTMLElement).click());
const opener = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Schedule')!;
const slots = () => [...document.querySelectorAll('ul[aria-label="Free times"] button')].map((b) => b.textContent);

describe('Schedule', () => {
  it('is closed until asked, and then suggests free times around the events shown', () => {
    show([event(1, 9, 9, 10), event(2, 9, 10, 11)]);
    expect(opener().getAttribute('aria-expanded')).toBe('false');
    expect(slots()).toEqual([]);
    click(opener());
    expect(opener().getAttribute('aria-expanded')).toBe('true');
    // 30 minutes: right after the meetings, a later one in the same gap, then tomorrow morning.
    expect(slots()).toEqual(['Today 11:00 AM – 11:30 AM', 'Today 12:30 PM – 1:00 PM', 'Tomorrow 9:00 AM – 9:30 AM', 'Tomorrow 10:30 AM – 11:00 AM']);
  });

  it('offers an hour as well as half an hour', () => {
    show([event(1, 9, 9, 16, [])]);
    click(opener());
    expect(slots()[0]).toBe('Today 4:00 PM – 4:30 PM');
    const hour = [...document.querySelectorAll('[role=group] button')].find((b) => b.textContent === '60 min')!;
    click(hour);
    expect(slots()[0]).toBe('Today 4:00 PM – 5:00 PM');
    expect(hour.getAttribute('aria-pressed')).toBe('true');
  });

  it('hands the chosen start and its words to the caller', () => {
    const onPick = show([]);
    click(opener());
    const first = document.querySelector<HTMLButtonElement>('ul[aria-label="Free times"] button')!;
    click(first);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0]).toEqual(new Date(2026, 10, 9, 9, 0));
    expect(onPick.mock.calls[0][1]).toBe('Today 9:00 AM – 9:30 AM');
  });

  it('ignores all-day events and free time (transparent) events', () => {
    const allDay = { ...event(1, 9, 9, 10), data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:ad', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20261109', 'DTEND;VALUE=DATE:20261110', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n') };
    show([allDay, event(2, 9, 9, 17, ['TRANSP:TRANSPARENT'])]);
    click(opener());
    expect(slots()[0]).toBe('Today 9:00 AM – 9:30 AM');
  });

  it('says so when nothing is free, and follows the end of the working day in Settings', () => {
    show([event(1, 9, 9, 17), event(2, 10, 9, 17)]);
    click(opener());
    expect(slots()).toEqual([]);
    expect(document.body.textContent).toContain('No free time of that length today or tomorrow, within working hours.');
    flushSync(() => useSettings.setState({ dayEndHour: 18 }));
    expect(slots()[0]).toBe('Today 5:00 PM – 5:30 PM');
  });
});
