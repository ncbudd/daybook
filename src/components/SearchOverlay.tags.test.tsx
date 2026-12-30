// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs } from '@/lib/ical/events';
import { createTaskIcs, emptyTask } from '@/lib/ical/tasks';
import type { EventData } from '@/lib/ical/types';
import { clearSearchCache } from '@/lib/searchIndex';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { SearchOverlay } from './SearchOverlay';

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
});

beforeEach(() => {
  clearSearchCache();
  useSettings.setState({ timeFormat: '12h' });
  useUi.setState({ searchOpen: false, searchQuery: '' });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  useData.setState({ calendars: [], objects: {} });
  useUi.setState({ searchOpen: false, searchQuery: '' });
  clearSearchCache();
});

const cal = (id: string, name: string, components: ('VEVENT' | 'VTODO')[]): Calendar => ({
  id,
  accountId: 'local',
  name,
  color: '#3366cc',
  components,
  readOnly: false,
  visible: true,
  order: 0,
});

const event = (title: string, categories: string[]): EventData => ({
  uid: `e-${title}`,
  title,
  description: '',
  location: '',
  start: new Date(2026, 10, 12, 9),
  end: new Date(2026, 10, 12, 10),
  allDay: false,
  timezone: 'Europe/Berlin',
  alarms: [],
  busy: true,
  attendees: [],
  categories,
});

describe('SearchOverlay tag search', () => {
  it('runs tag: queries alone, shares known tags across events and tasks, and mentions tag: in help text', async () => {
    const eventsCal = cal('events', 'Events', ['VEVENT']);
    const tasksCal = cal('tasks', 'Tasks', ['VTODO']);
    const objects = {
      events: {
        'e1.ics': { url: 'e1.ics', etag: '"1"', calendarId: 'events', data: createEventIcs(event('Sprint', ['Work'])) },
      },
      tasks: {
        't1.ics': { url: 't1.ics', etag: '"1"', calendarId: 'tasks', data: createTaskIcs(emptyTask({ uid: 't1', title: 'Tidy bench', categories: ['Workshop'] })) },
        't2.ics': { url: 't2.ics', etag: '"1"', calendarId: 'tasks', data: createTaskIcs(emptyTask({ uid: 't2', title: 'Send memo', categories: ['work'] })) },
      },
    };
    useData.setState({ calendars: [eventsCal, tasksCal], objects, accounts: [], revision: 1 });
    useUi.setState({ searchOpen: true, searchQuery: 'tag:work' });

    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root!.render(h(SearchOverlay)));

    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(2));
    const titles = [...document.querySelectorAll('[role="option"]')].map((el) => el.textContent ?? '');
    expect(titles.some((s) => s.includes('Sprint'))).toBe(true);
    expect(titles.some((s) => s.includes('Send memo'))).toBe(true);
    // 'Work' is known across events & tasks, so 'Workshop' is not included for tag:work.
    expect(titles.some((s) => s.includes('Tidy bench'))).toBe(false);
    // Help text mentions tag:.
    expect(document.body.textContent).toContain('tag:work');

    // Prefix fallback when no known tag equals 'wor'.
    act(() => useUi.getState().setSearch(true, 'tag:wor'));
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(3));
  });
});
