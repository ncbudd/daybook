// @vitest-environment jsdom
// The Agenda keeps each day's date at the top of the screen while the day scrolls (phones, ENH-6).
import { createElement as h } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFormatter } from '@/hooks/useFormat';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import type { Occurrence } from '@/lib/ical/types';
import { AgendaView } from './AgendaView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const data = vi.hoisted(() => ({ occurrences: [] as Occurrence[] }));
vi.mock('@/hooks/useCalendarData', () => ({
  useOccurrences: () => data.occurrences,
  useTasks: () => [],
  useCalendarMap: () => new Map(),
}));
vi.mock('@/daybook/DayWeather', () => ({ DayWeather: () => null }));

let root: Root | null = null;

function occ(title: string, day: number): Occurrence {
  return {
    key: title,
    objectUrl: `u/${title}`,
    calendarId: 'c',
    uid: title,
    title,
    location: '',
    description: '',
    start: new Date(2026, 10, day, 9),
    end: new Date(2026, 10, day, 10),
    allDay: false,
    busy: true,
    isRecurring: false,
    isException: false,
    alarms: [],
    floating: false,
  } as Occurrence;
}

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }),
  });
  useSettings.setState({ weekStartsOn: 0 });
  useUi.setState({ view: 'agenda', date: new Date(2026, 10, 4) });
  data.occurrences = [occ('Dentist', 5), occ('Gym', 6)];
  document.body.innerHTML = '<div id="root"></div>';
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

describe('Agenda day headers', () => {
  it('stick to the top while their day scrolls, one per day', async () => {
    root = createRoot(document.getElementById('root')!);
    await act(async () => root!.render(h(AgendaView)));
    const heads = [...document.querySelectorAll<HTMLElement>('[data-agenda-day-header]')];
    expect(heads).toHaveLength(2);
    for (const head of heads) {
      // The button itself or the column that holds it (with the day's weather).
      const column = head.classList.contains('sticky') ? head : head.parentElement!;
      expect(column.classList.contains('sticky')).toBe(true);
      expect(column.classList.contains('top-2')).toBe(true);
      // Still a button that opens the day.
      expect(head.tagName).toBe('BUTTON');
    }
  });
});

describe('An event of no length', () => {
  it('at midnight has a time of its own, not one that goes on to another day', async () => {
    useSettings.setState({ timeFormat: '24h' });
    const midnight = new Date(2026, 10, 5);
    data.occurrences = [{ ...occ('Launch', 5), start: midnight, end: midnight }];
    root = createRoot(document.getElementById('root')!);
    await act(async () => root!.render(h(AgendaView)));
    const time = document.querySelector('[data-occ="Launch"] span.tabular-nums')!.textContent;
    expect(time).toBe(makeFormatter('en', '24h').timeRange(midnight, midnight));
  });
});

describe('An event that is off', () => {
  it('says so to a screen reader too, not only with a line through its title', async () => {
    data.occurrences = [{ ...occ('Dentist', 5), status: 'CANCELLED' }, { ...occ('Lunch', 6), selfStatus: 'DECLINED' }, occ('Gym', 6)];
    root = createRoot(document.getElementById('root')!);
    await act(async () => root!.render(h(AgendaView)));
    const name = (key: string) => document.querySelector(`[data-occ="${key}"]`)!.textContent;
    expect(name('Dentist')).toContain('Dentist, Canceled');
    expect(name('Lunch')).toContain('Lunch, Declined');
    expect(name('Gym')).not.toContain(',');
  });
});
