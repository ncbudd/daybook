// @vitest-environment jsdom
// The back button closes the task card (and the round "+" menu) before anything behind them moves.
import { act, createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Fab } from '@/components/layout/Fab';
import { handleBackButton } from '@/components/onboarding/back';
import { getParsedObject } from '@/hooks/useCalendarData';
import { readTask } from '@/lib/ical/tasks';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { TaskCardHost, openTaskCard } from './TaskCard';

vi.mock('@/lib/actions', () => ({ startNewEvent: vi.fn(), openNewTask: vi.fn(), deleteTask: vi.fn(), moveTask: vi.fn(), openEditTask: vi.fn(), toggleTask: vi.fn() }));

const list: Calendar = { id: 'local|tasks', accountId: 'local', remoteId: 'tasks', name: 'Tasks', color: '#2d772a', components: ['VTODO'], readOnly: false, visible: true, order: 0 };
const raw = { url: 't.ics', etag: '1', calendarId: list.id, data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:u1', 'SUMMARY:Write report', 'DUE;VALUE=DATE:20261112', 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n') };
let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} }),
  });
  useSettings.setState({ fabAction: 'menu', timeFormat: '12h' });
  useData.setState({ calendars: [list], objects: { [list.id]: { [raw.url]: raw } } });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  useData.setState({ calendars: [], objects: {} });
});

describe('the back button', () => {
  it('closes the task card, and answers the press', () => {
    flushSync(() => root!.render(h(TaskCardHost)));
    flushSync(() => openTaskCard(readTask(getParsedObject(raw.url)!)!));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    let handled = false;
    flushSync(() => void (handled = handleBackButton()));
    expect(handled).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('is not the only way: the handle pulled down closes the card, let go sooner it stays', () => {
    HTMLElement.prototype.setPointerCapture = () => {};
    flushSync(() => root!.render(h(TaskCardHost)));
    flushSync(() => openTaskCard(readTask(getParsedObject(raw.url)!)!));
    const pull = (to: number) => {
      const handle = document.querySelector('[data-sheet-handle]')!;
      const fire = (type: string, y: number) => handle.dispatchEvent(new PointerEvent(type, { bubbles: true, clientY: y, pointerId: 3, pointerType: 'touch', button: 0, isPrimary: true }));
      act(() => {
        fire('pointerdown', 100);
        fire('pointermove', to);
        fire('pointerup', to);
      });
    };
    pull(100);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    pull(400);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('is not answered by a card that is not there (the calendar behind keeps its own back)', () => {
    flushSync(() => root!.render(h(TaskCardHost)));
    expect(handleBackButton()).toBe(false);
  });

  it('closes the open "+" menu', () => {
    flushSync(() => root!.render(h(Fab)));
    flushSync(() => document.querySelector<HTMLButtonElement>('button[aria-haspopup]')!.click());
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    let handled = false;
    flushSync(() => void (handled = handleBackButton()));
    expect(handled).toBe(true);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(handleBackButton()).toBe(false);
  });

  it('moves the focus into the "+" menu, with the arrows between its items, and back to the button when it closes', () => {
    flushSync(() => root!.render(h(Fab)));
    const button = document.querySelector<HTMLButtonElement>('button[aria-haspopup]')!;
    flushSync(() => button.click());
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(document.activeElement).toBe(items[0]);
    flushSync(() => void items[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(items[1]);
    flushSync(() => void items[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })));
    flushSync(() => void items[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(items[items.length - 1]);
    flushSync(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});
