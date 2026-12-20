// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Occurrence, Task } from '@/lib/ical/types';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { YearView } from './YearView';
import { AgendaView } from './AgendaView';

const data = vi.hoisted(() => ({ occurrences: [] as Occurrence[], tasks: [] as Task[] }));
vi.mock('@/hooks/useCalendarData', () => ({
  useCalendarMap: () => new Map([['work', { id: 'work', color: '#0a7268' }]]),
  useOccurrences: () => data.occurrences,
  useTasks: () => data.tasks,
}));
const actions = vi.hoisted(() => ({ openEditTask: vi.fn(), toggleTask: vi.fn(() => Promise.resolve()) }));
const taskCard = vi.hoisted(() => ({ openTaskCard: vi.fn() }));
vi.mock('@/daybook/TaskCard', () => taskCard);
vi.mock('@/lib/actions', () => actions);

let width = 360;
let root: Root | null = null;

beforeAll(() => {
  // Each month's section sits 300 px below the one two before it (two to a row).
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      const month = this.dataset.month;
      return month === undefined ? 0 : 12 + Math.floor(Number(month) / 2) * 300;
    },
  });
});

beforeEach(() => {
  width = 360;
  data.occurrences = [];
  data.tasks = [];
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => {
      const max = /max-width: (\d+)px/.exec(query);
      return { matches: max ? width <= Number(max[1]) : false, media: query, addEventListener() {}, removeEventListener() {} };
    },
  });
  useSettings.setState({ weekStartsOn: 1, showTasksInCalendar: true, showCompletedTasks: false });
});

afterEach(() => {
  root?.unmount();
  root = null;
});

function draw(view: typeof YearView | typeof AgendaView) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  flushSync(() => root!.render(h(view)));
  return host;
}

describe('the days of the year', () => {
  it('have a name with the full date, and mark today', () => {
    useUi.setState({ view: 'year', date: new Date(2026, 10, 12) });
    const host = draw(YearView);
    const day = host.querySelector<HTMLButtonElement>('button[aria-label="Thursday, November 12"]');
    expect(day?.textContent).toBe('12');
    const today = new Date();
    useUi.setState({ view: 'year', date: today });
    root!.unmount();
    const again = draw(YearView);
    expect(again.querySelectorAll('button[aria-current="date"]')).toHaveLength(1);
  });

  it('shows dots across a full year for an event that started in the prior year and spans >62 days', () => {
    data.occurrences = [
      {
        key: 'long',
        objectUrl: 'long',
        calendarId: 'work',
        uid: 'long',
        title: 'Sabbatical',
        location: '',
        description: '',
        start: new Date(2025, 9, 1),
        end: new Date(2026, 4, 15),
        allDay: true,
        busy: true,
        isRecurring: false,
        isException: false,
        alarms: [],
        floating: false,
      } as Occurrence,
    ];
    useUi.setState({ view: 'year', date: new Date(2026, 0, 1) });
    const host = draw(YearView);
    // Both Jan 5 and May 10 are >62 days from Oct 1 2025 and must still have dots.
    expect(host.querySelector('button[aria-label="Monday, January 5"] span')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Sunday, May 10"] span')).not.toBeNull();
  });
});

describe('the year on a phone', () => {
  it('shows two months side by side and opens at this month', () => {
    const now = new Date();
    useUi.setState({ view: 'year', date: now });
    const host = draw(YearView);
    expect(host.querySelector('[data-year-grid]')!.classList).toContain('grid-cols-2');
    const scroller = host.firstElementChild as HTMLElement;
    expect(scroller.scrollTop).toBe(Math.max(0, 12 + Math.floor(now.getMonth() / 2) * 300 - 8));
  });

  it('opens another year at January', () => {
    useUi.setState({ view: 'year', date: new Date(new Date().getFullYear() + 1, 5, 1) });
    const host = draw(YearView);
    expect((host.firstElementChild as HTMLElement).scrollTop).toBe(0);
  });

  it('keeps its columns on a computer', () => {
    width = 1280;
    useUi.setState({ view: 'year', date: new Date() });
    const host = draw(YearView);
    expect(host.querySelector('[data-year-grid]')!.classList).toContain('xl:grid-cols-4');
    expect((host.firstElementChild as HTMLElement).scrollTop).toBe(0);
  });
});

describe('the agenda', () => {
  it('lists a task like an event, with a ring that ticks it off', () => {
    const due = new Date(2026, 9, 16, 15);
    data.tasks = [{ title: 'Pay rent', calendarId: 'list', objectUrl: 'task1', completed: false, due, dueAllDay: false } as Task];
    useUi.setState({ view: 'agenda', date: new Date(2026, 9, 16) });
    const host = draw(AgendaView);
    const row = host.querySelector('[data-agenda-task]')!;
    expect(row.className).not.toMatch(/\bborder\b/);
    expect(row.textContent).toContain('Pay rent');
    flushSync(() => row.querySelector<HTMLElement>('[role="checkbox"]')!.click());
    expect(actions.toggleTask).toHaveBeenCalledWith(data.tasks[0]);
    flushSync(() => [...row.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent?.includes('Pay rent'))!.click());
    // Daybook: the task's card opens (with Mark completed and the editor a tap away).
    expect(taskCard.openTaskCard).toHaveBeenCalledWith(data.tasks[0], expect.anything());
  });

  it('leaves room under its last day for the new-event button', () => {
    data.tasks = [{ title: 'Pay rent', calendarId: 'list', objectUrl: 'task1', completed: false, due: new Date(2026, 9, 16, 15), dueAllDay: false } as Task];
    useUi.setState({ view: 'agenda', date: new Date(2026, 9, 16) });
    const host = draw(AgendaView);
    expect(host.querySelector('[data-pager]')!.classList).toContain('pb-20');
  });

  it('follows settings.showCompletedTasks', () => {
    data.tasks = [{ title: 'File taxes', calendarId: 'work', objectUrl: 't1', uid: 't1', completed: true, due: new Date(2026, 9, 16, 15), dueAllDay: false } as Task];
    useUi.setState({ view: 'agenda', date: new Date(2026, 9, 16) });
    useSettings.setState({ showTasksInCalendar: true, showCompletedTasks: false });
    const host = draw(AgendaView);
    expect(host.textContent).not.toContain('File taxes');
    flushSync(() => useSettings.setState({ showCompletedTasks: true }));
    expect(host.textContent).toContain('File taxes');
  });
});
