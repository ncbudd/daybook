// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const actions = vi.hoisted(() => ({ toggleTask: vi.fn(() => Promise.resolve(true)), deleteTask: vi.fn(() => Promise.resolve()), openEditTask: vi.fn() }));
vi.mock('@/lib/actions', async (orig) => ({ ...(await orig<typeof import('@/lib/actions')>()), ...actions }));

import { useKeyboardUiState } from '@/hooks/useKeyboardUi';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { registerUndo } from '@/lib/undoStack';
import { TasksPanel } from './TasksPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const list: Calendar = { id: 'local|tasks', accountId: 'local', remoteId: 'tasks', name: 'Tasks', color: '#2d772a', components: ['VTODO'], readOnly: false, visible: true, order: 0 };
const todo = (uid: string, title: string) => ({ url: `${uid}.ics`, etag: '1', calendarId: list.id, data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', `UID:${uid}`, `SUMMARY:${title}`, 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n') });

let root: Root;
const press = (key: string) => act(async () => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
const on = () => (document.activeElement as HTMLElement).dataset.taskTitle;

beforeEach(async () => {
  Element.prototype.checkVisibility = () => true;
  Element.prototype.scrollIntoView = () => {};
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: /device-width|max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} }) });
  document.documentElement.setAttribute('data-kp', '');
  useKeyboardUiState.setState({ typed: true });
  for (const fn of Object.values(actions)) fn.mockClear();
  useSettings.setState({ tasksPanelOpen: true, showCompletedTasks: false, tasksSmartList: 'anytime' });
  useData.setState({ calendars: [list], objects: { [list.id]: Object.fromEntries([todo('a', 'Alpha'), todo('b', 'Beta')].map((o) => [o.url, o])) } });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(h(TasksPanel)));
  await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-kp');
  useKeyboardUiState.setState({ typed: false });
  useSettings.setState({ tasksPanelOpen: false });
  useData.setState({ calendars: [], objects: {} });
});

describe('the tasks panel on a keyboard phone', () => {
  it('J and K go from task to task from the moment it opens, Space completes and E edits', async () => {
    await press('j');
    const first = on();
    expect(first).toBeTruthy();
    await press('j');
    const second = on();
    expect(second).not.toBe(first);
    await press('k');
    expect(on()).toBe(first);
    await press('e');
    expect(actions.openEditTask).toHaveBeenCalledOnce();
    await press(' ');
    expect(actions.toggleTask).toHaveBeenCalledOnce();
    // The next task has the keyboard, as the completed one leaves the list.
    expect(on()).toBe(second);
    await press('Backspace');
    expect(actions.deleteTask).toHaveBeenCalledOnce();
  });

  it('N goes to the field, where the letters are letters again; G closes the panel', async () => {
    await press('n');
    expect((document.activeElement as HTMLElement).hasAttribute('data-task-add')).toBe(true);
    await press('g');
    expect(useSettings.getState().tasksPanelOpen).toBe(true);
    (document.activeElement as HTMLElement).blur();
    await press('g');
    expect(useSettings.getState().tasksPanelOpen).toBe(false);
  });

  it('U undoes the last change, which the message above the panel offers', async () => {
    const undo = vi.fn();
    registerUndo('Task saved', undo);
    await press('u');
    expect(undo).toHaveBeenCalledOnce();
    // Nothing is left to undo.
    await press('u');
    expect(undo).toHaveBeenCalledOnce();
  });

  it('M opens the menu that moves all overdue tasks, and does nothing without any', async () => {
    await press('m');
    expect(document.querySelector('[role=menu]')).toBeNull();
    const late = todo('late', 'Late');
    late.data = late.data.replace('END:VTODO', 'DUE;VALUE=DATE:20200102\r\nEND:VTODO');
    await act(async () => {
      useSettings.setState({ tasksSmartList: 'today' });
      useData.setState({ objects: { [list.id]: { [late.url]: late } } });
    });
    expect(document.querySelector('[data-move-all]')!.textContent).toBe('Move allM');
    await press('m');
    expect(document.querySelector('[role=menu]')!.textContent).toContain('To tomorrow');
  });

  it('has no such keys on other screens', async () => {
    document.documentElement.removeAttribute('data-kp');
    await press('j');
    expect(on()).toBeUndefined();
  });
});
