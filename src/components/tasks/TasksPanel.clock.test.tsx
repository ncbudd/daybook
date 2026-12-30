// @vitest-environment jsdom
// The panel's groups follow the clock: left open over midnight, yesterday's tasks are Overdue, not Today.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { TasksPanel } from './TasksPanel';

const list: Calendar = { id: 'local|tasks', accountId: 'local', remoteId: 'tasks', name: 'Tasks', color: '#2d772a', components: ['VTODO'], readOnly: false, visible: true, order: 0 };
const raw = { url: 't.ics', etag: '1', calendarId: list.id, data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:u1', 'SUMMARY:Pay rent', 'DUE;VALUE=DATE:20261109', 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n') };

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 9, 23, 58));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.useRealTimers();
  document.body.innerHTML = '';
  useData.setState({ calendars: [], objects: {} });
});

const headings = () => [...document.querySelectorAll('section > div > button:first-child')].map((b) => b.textContent?.replace(/\d+$/, ''));

describe('the tasks panel over midnight', () => {
  it('moves a task due yesterday from Today to Overdue without a change in the store', () => {
    useSettings.setState({ tasksPanelOpen: true, tasksSmartList: 'today', tasksSort: 'date', showCompletedTasks: false });
    useData.setState({ calendars: [list], objects: { [list.id]: { [raw.url]: raw } } });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    act(() => root!.render(h(TasksPanel)));
    expect(headings()).toEqual(['Today']);
    act(() => void vi.advanceTimersByTime(3 * 60000));
    expect(headings()).toEqual(['Overdue']);
  });

  it('stops ticking when the panel goes', () => {
    useSettings.setState({ tasksPanelOpen: true, tasksSmartList: 'today' });
    useData.setState({ calendars: [list], objects: { [list.id]: { [raw.url]: raw } } });
    const before = vi.getTimerCount();
    root = createRoot(document.body.appendChild(document.createElement('div')));
    act(() => root!.render(h(TasksPanel)));
    expect(vi.getTimerCount()).toBeGreaterThan(before);
    act(() => root!.unmount());
    root = null;
    expect(vi.getTimerCount()).toBe(before);
  });
});
