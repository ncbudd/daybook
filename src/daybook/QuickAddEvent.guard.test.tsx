// @vitest-environment jsdom
// Quick add: closing with a typed sentence asks first, and the mic cannot start twice or outlive the dialog.
import { act, createElement as h, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEditor } from '@/components/events/EventEditor';
import { TaskEditor } from '@/components/tasks/TaskEditor';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { QuickAddEventHost, openQuickAddEvent } from './QuickAddEvent';
import type { Listening } from './speech';

const speech = vi.hoisted(() => ({ speechAvailable: vi.fn(() => Promise.resolve(true)), startListening: vi.fn() }));
vi.mock('./speech', () => speech);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const cal: Calendar = { id: 'a|personal', accountId: 'a', name: 'Personal', color: '#336699', components: ['VEVENT'], readOnly: false, visible: true, order: 0 };
const taskList: Calendar = { id: 'a|tasks', accountId: 'a', name: 'Tasks', color: '#2d772a', components: ['VTODO'], readOnly: false, visible: true, order: 1 };

beforeEach(() => {
  speech.startListening.mockReset();
  useSettings.setState({ defaultCalendarId: 'a|personal', defaultTaskListId: 'a|tasks', defaultEventDuration: 60, defaultAlarms: [10], calendarAlarms: {} });
  useData.setState({ calendars: [cal, taskList] });
  useUi.setState({ confirmPrompt: null });
  document.body.innerHTML = '<div id="root"></div>';
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  useUi.setState({ confirmPrompt: null, eventEditor: null, taskEditor: null });
});

async function open() {
  root = createRoot(document.getElementById('root')!);
  await act(async () => root!.render(h(Fragment, null, h(QuickAddEventHost), h(EventEditor), h(TaskEditor))));
  await act(async () => openQuickAddEvent());
  return document.getElementById('quick-add-event-input') as HTMLInputElement;
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const escape = () => act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
const mic = () => document.querySelector<HTMLButtonElement>('[data-quick-mic]')!;

describe('Quick add closing', () => {
  it('asks before Escape throws away a typed sentence', async () => {
    const input = await open();
    await type(input, 'Lunch with Ola fri noon');
    await escape();
    expect(useUi.getState().confirmPrompt).not.toBeNull();
    expect(document.getElementById('quick-add-event-input')).not.toBeNull();
    await act(async () => useUi.getState().confirmPrompt!.resolve(true));
    expect(document.getElementById('quick-add-event-input')).toBeNull();
  });

  it('asks in the full editor too, before the sentence that filled it is thrown away', async () => {
    const input = await open();
    await type(input, 'Lunch with Ola fri noon');
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'More options')!.click());
    expect(useUi.getState().eventEditor?.data.title).toBe('Lunch with Ola');
    await escape();
    expect(useUi.getState().confirmPrompt).not.toBeNull();
    expect(useUi.getState().eventEditor).not.toBeNull();
  });

  it('asks in the task editor too, when More options fills it from quick add', async () => {
    const input = await open();
    await type(input, 'todo: Water plants every fri');
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'More options')!.click());
    expect(useUi.getState().taskEditor?.data.title).toBe('Water plants');
    await escape();
    expect(useUi.getState().confirmPrompt).not.toBeNull();
    expect(useUi.getState().taskEditor).not.toBeNull();
  });

  it('closes at once when nothing was typed', async () => {
    await open();
    await escape();
    expect(useUi.getState().confirmPrompt).toBeNull();
    expect(document.getElementById('quick-add-event-input')).toBeNull();
  });
});

describe('Quick add microphone', () => {
  const session = (): Listening & { cancel: ReturnType<typeof vi.fn> } => ({ stop: vi.fn(), cancel: vi.fn(), screen: false, done: new Promise<string>(() => {}) }) as never;

  it('starts one recognizer when tapped twice while it is starting', async () => {
    await open();
    let resolve!: (s: Listening) => void;
    speech.startListening.mockReturnValue(new Promise<Listening>((r) => (resolve = r)));
    await act(async () => mic().click());
    await act(async () => mic().click());
    expect(speech.startListening).toHaveBeenCalledTimes(1);
    await act(async () => resolve(session()));
  });

  it('cancels a session that came up after the dialog was closed', async () => {
    await open();
    let resolve!: (s: Listening) => void;
    speech.startListening.mockReturnValue(new Promise<Listening>((r) => (resolve = r)));
    await act(async () => mic().click());
    await escape();
    expect(document.getElementById('quick-add-event-input')).toBeNull();
    const late = session();
    await act(async () => resolve(late));
    expect(late.cancel).toHaveBeenCalledTimes(1);
  });
});
