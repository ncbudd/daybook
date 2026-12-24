// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Calendar } from '@/store/data';
import type { Occurrence, Task } from '@/lib/ical/types';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { KeyMonth } from './KeyMonth';

const data = vi.hoisted(() => ({ occurrences: [] as Occurrence[], tasks: [] as Task[] }));
vi.mock('@/hooks/useCalendarData', () => ({
  useCalendarMap: () => new Map([['work', { id: 'work', color: '#0a7268', readOnly: false } as Calendar]]),
  useOccurrences: () => data.occurrences,
  useTasks: () => data.tasks,
}));

let root: Root | null = null;
const occ = (key: string, start: Date, end: Date, more: Partial<Occurrence> = {}) =>
  ({ key, objectUrl: key, calendarId: 'work', uid: key, title: key, location: '', description: '', start, end, allDay: false, ...more }) as Occurrence;

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
});
beforeEach(() => {
  useSettings.setState({ weekStartsOn: 1, showTasksInCalendar: true, showCompletedTasks: false, timeFormat: '12h', dimPastEvents: false });
  useUi.setState({ view: 'month', date: new Date(2026, 9, 14), popover: null });
  data.occurrences = [
    occ('Late', new Date(2026, 9, 14, 18), new Date(2026, 9, 14, 19)),
    occ('Early', new Date(2026, 9, 14, 8), new Date(2026, 9, 14, 9)),
    occ('Trip', new Date(2026, 9, 15), new Date(2026, 9, 18), { allDay: true }),
    ...Array.from({ length: 6 }, (_, i) => occ(`Busy ${i}`, new Date(2026, 9, 20, 9 + i), new Date(2026, 9, 20, 10 + i))),
  ];
  data.tasks = [];
  root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root!.render(h(KeyMonth)));
});
afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
});

const day = (n: number) => document.querySelector<HTMLButtonElement>(`[data-day="${new Date(2026, 9, n).getTime()}"]`)!;
const dots = (n: number) => day(n).lastElementChild!.childElementCount;
const listed = () => [...document.querySelectorAll('[data-occ]')].map((e) => e.textContent);

describe('the month on a keyboard phone', () => {
  it('has a dot for each event of a day, four at most, on every day an event lasts', () => {
    expect([13, 14, 15, 16, 17, 18, 20].map(dots)).toEqual([0, 2, 1, 1, 1, 0, 4]);
  });

  it('lists the chosen day underneath in time order', () => {
    expect(listed()).toEqual(['8:00 AMEarly', '6:00 PMLate']);
    flushSync(() => useUi.setState({ date: new Date(2026, 9, 16) }));
    expect(listed()).toEqual(['All dayTrip']);
    flushSync(() => useUi.setState({ date: new Date(2026, 9, 13) }));
    expect(document.querySelector('h2')!.textContent).toContain('nothing planned');
  });

  it('says when an event that began the day before ends', () => {
    root!.unmount();
    data.occurrences = [occ('Party', new Date(2026, 9, 13, 22), new Date(2026, 9, 14, 2)), occ('Drive', new Date(2026, 9, 13, 9), new Date(2026, 9, 15, 12))];
    root = createRoot(document.body.appendChild(document.createElement('div')));
    flushSync(() => root!.render(h(KeyMonth)));
    expect(listed().sort()).toEqual(['All dayDrive', '– 2:00 AMParty']);
  });

  it('chooses a day with one tap and opens it with the second', () => {
    flushSync(() => day(20).click());
    expect(useUi.getState()).toMatchObject({ view: 'month' });
    expect(useUi.getState().date.getDate()).toBe(20);
    expect(day(20).getAttribute('aria-pressed')).toBe('true');
    flushSync(() => day(20).click());
    expect(useUi.getState().view).toBe('day');
  });

  it("opens an event's sheet from the list", () => {
    flushSync(() => document.querySelector<HTMLButtonElement>('[data-occ="Early"]')!.click());
    expect(useUi.getState().popover?.occurrence.key).toBe('Early');
  });
});
