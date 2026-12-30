// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getParsedObject } from '@/hooks/useCalendarData';
import { createTaskIcs, emptyTask, readTask } from '@/lib/ical/tasks';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { TaskCardHost, closeTaskCard, isTaskCardOpen, openTaskCard } from './TaskCard';

const list: Calendar = {
  id: 'local|tasks',
  accountId: 'local',
  remoteId: 'tasks',
  name: 'Tasks',
  color: '#2d772a',
  components: ['VTODO'],
  readOnly: false,
  visible: true,
  order: 0,
};

let root: Root | null = null;

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
});

beforeEach(() => {
  useSettings.setState({ timeFormat: '12h' });
  useUi.setState({ searchOpen: false, searchQuery: '' });
  closeTaskCard();
});

afterEach(() => {
  closeTaskCard();
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
  useData.setState({ calendars: [], objects: {} });
  useUi.setState({ searchOpen: false, searchQuery: '' });
});

function openWith(categories: string[]) {
  const ics = createTaskIcs(emptyTask({ uid: 't1', title: 'Write report', categories }));
  const raw = { url: 't.ics', etag: '"1"', calendarId: list.id, data: ics };
  useData.setState({ calendars: [list], objects: { [list.id]: { [raw.url]: raw } } });
  root?.unmount();
  document.body.innerHTML = '';
  root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root!.render(h(TaskCardHost)));
  const task = readTask(getParsedObject(raw.url)!)!;
  flushSync(() => openTaskCard(task));
}

describe('tags on TaskCard', () => {
  it('omits the tags row when the task has no tags', () => {
    openWith([]);
    expect(document.querySelector('[aria-label^="Search tag"]')).toBeNull();
  });

  it('shows quiet tag pills that close the card and open search with tag: (quoted when spaced)', () => {
    openWith(['work', 'two words']);
    const workPill = document.querySelector<HTMLButtonElement>('button[aria-label="Search tag work"]')!;
    expect(workPill.textContent).toBe('work');
    expect(workPill.className).toContain('bg-bg-weak');
    expect(workPill.className).toContain('text-text-weak');

    flushSync(() => workPill.click());
    expect(isTaskCardOpen()).toBe(false);
    expect(useUi.getState().searchOpen).toBe(true);
    expect(useUi.getState().searchQuery).toBe('tag:work');

    openWith(['work', 'two words']);
    flushSync(() => document.querySelector<HTMLButtonElement>('button[aria-label="Search tag two words"]')!.click());
    expect(isTaskCardOpen()).toBe(false);
    expect(useUi.getState().searchOpen).toBe(true);
    expect(useUi.getState().searchQuery).toBe('tag:"two words"');
  });
});
