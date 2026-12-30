// @vitest-environment jsdom
import { createElement as h } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useKeyboardUiState } from '@/hooks/useKeyboardUi';
import { useUi } from '@/store/ui';
import { QuickAddEventHost, openQuickAddEvent } from './QuickAddEvent';

const save = vi.hoisted(() => vi.fn((_state: unknown, _data: unknown, _calendar: string, close: () => void) => (close(), Promise.resolve(true))));
const addTask = vi.hoisted(() => vi.fn((..._args: unknown[]) => Promise.resolve(true)));
const newTask = vi.hoisted(() => vi.fn((..._args: unknown[]) => {}));
vi.mock('@/lib/actions', async (orig) => ({ ...(await orig<typeof import('@/lib/actions')>()), saveEvent: save, quickAddTask: addTask, openNewTask: newTask }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

const cal = (id: string, name: string, color: string): Calendar => ({ id, accountId: 'a', name, color, components: ['VEVENT'], readOnly: false, visible: true, order: id === 'a|personal' ? 0 : 1 });
const list = (id: string, name: string, color: string, readOnly = false): Calendar => ({ id, accountId: 'a', name, color, components: ['VTODO'], readOnly, visible: true, order: id === 'a|tasks' ? 0 : 1 });

beforeEach(() => {
  save.mockClear();
  addTask.mockReset().mockResolvedValue(true);
  newTask.mockClear();
  useSettings.setState({ defaultCalendarId: 'a|personal', defaultTaskListId: 'a|tasks', defaultEventDuration: 60, defaultAlarms: [10], calendarAlarms: {} });
  useData.setState({ calendars: [cal('a|personal', 'Personal', '#336699'), cal('a|work', 'Work', '#aa3333')] });
  useUi.setState({ toasts: [] });
  document.body.innerHTML = '<div id="root"></div>';
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

async function open() {
  root = createRoot(document.getElementById('root')!);
  await act(async () => root!.render(h(QuickAddEventHost)));
  await act(async () => openQuickAddEvent());
  return document.getElementById('quick-add-event-input') as HTMLInputElement;
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const text = (sel: string) => document.querySelector(sel)?.textContent ?? null;
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
const addButton = () => button('Add event')!;
const modeButton = (label: 'Event' | 'Task') => [...document.querySelectorAll<HTMLButtonElement>('[role=group] button')].find((b) => b.textContent === label);

describe('Quick add event: calendar, reminder and repeat', () => {
  it('names the calendar the event goes to, the default one when none is given', async () => {
    const input = await open();
    await type(input, 'Lunch tomorrow noon');
    expect(text('[data-quick-calendar]')).toBe('Calendar: Personal (default)');
    expect(text('[data-quick-repeat]')).toBeNull();
    expect(text('[data-quick-alarm]')).toBeNull();
  });

  it('shows the calendar, repeat and reminder of the tokens, and drops them from the title', async () => {
    const input = await open();
    await type(input, 'Standup #work every weekday 9am !15m');
    expect(text('[data-quick-calendar]')).toBe('Calendar: Work');
    expect(text('[data-quick-repeat]')).toContain('Repeat:');
    expect(text('[data-quick-alarm]')).toBe('Reminder: 15 minutes before');
    expect(document.querySelector('.bg-bg-weak .font-semibold')?.textContent).toBe('Standup');
  });

  it('says when the calendar is unknown and the default gets the event', async () => {
    const input = await open();
    await type(input, 'Lunch #nope fri noon');
    expect(text('[data-quick-calendar]')).toBe('No calendar called "nope": using Personal');
  });

  it('saves the event in that calendar with the reminder and repeat', async () => {
    const input = await open();
    await type(input, 'Standup #work every weekday 9am !15m !1h');
    await act(async () => addButton().click());
    expect(save).toHaveBeenCalledOnce();
    const [draft, data, calendarId] = save.mock.calls[0] as unknown as [{ calendarId: string }, { title: string; alarms: number[]; rrule?: { freq: string; byDay?: string[] } }, string];
    expect(calendarId).toBe('a|work');
    expect(draft.calendarId).toBe('a|work');
    expect(data.title).toBe('Standup');
    expect(data.alarms).toEqual([15, 60]);
    expect(data.rrule).toMatchObject({ freq: 'WEEKLY', byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] });
  });

  it('keeps the default reminders and no repeat for a plain line', async () => {
    const input = await open();
    await type(input, 'Lunch tomorrow noon');
    await act(async () => addButton().click());
    const data = (save.mock.calls[0] as unknown as [unknown, { alarms: number[]; rrule?: unknown }])[1];
    expect(data.alarms).toEqual([10]);
    expect(data.rrule).toBeUndefined();
  });

  it('shows a web address as truncated text and saves it on the event, while keeping unsafe ones in the title', async () => {
    const input = await open();
    expect(document.querySelector('h2')?.textContent).toBe('Quick add');
    await type(input, 'Dentist fri 3pm https://example.com/x');
    const urlRow = document.querySelector('[data-quick-url]')!;
    expect(urlRow.textContent).toBe('https://example.com/x');
    expect(urlRow.querySelector('a')).toBeNull();
    expect(urlRow.querySelector('.truncate')?.textContent).toBe('https://example.com/x');
    await act(async () => addButton().click());
    const data = (save.mock.calls[0] as unknown as [unknown, { title: string; url?: string }])[1];
    expect(data.title).toBe('Dentist');
    expect(data.url).toBe('https://example.com/x');

    // Reopen and test an address on localhost (refused by externalLink in jsdom).
    await act(async () => openQuickAddEvent());
    const input2 = document.getElementById('quick-add-event-input') as HTMLInputElement;
    await type(input2, 'Check http://localhost/secret fri 3pm');
    expect(document.querySelector('[data-quick-url]')).toBeNull();
    expect(document.querySelector('.bg-bg-weak .font-semibold')?.textContent).toBe('Check http://localhost/secret');
  });
});

describe('Quick add task mode', () => {
  beforeEach(() => {
    useData.setState({
      calendars: [
        cal('a|personal', 'Personal', '#336699'),
        cal('a|work', 'Work', '#aa3333'),
        list('a|tasks', 'Tasks', '#2d772a'),
        list('a|home', 'Home', '#b45309'),
      ],
    });
  });

  it('hides the mode control when there is no writable task list, and opens on Event when there is', async () => {
    useData.setState({ calendars: [cal('a|personal', 'Personal', '#336699'), list('a|ro', 'Read-only', '#2d772a', true)] });
    await open();
    expect(document.querySelector('[role=group]')).toBeNull();

    act(() => root?.unmount());
    root = null;
    useData.setState({ calendars: [cal('a|personal', 'Personal', '#336699'), list('a|tasks', 'Tasks', '#2d772a')] });
    await open();
    expect(modeButton('Event')?.getAttribute('aria-pressed')).toBe('true');
    expect(modeButton('Task')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('switches to task mode on the control or on todo:, to-do: and task: prefixes', async () => {
    const input = await open();
    await act(async () => modeButton('Task')!.click());
    expect(input.placeholder).toBe('Water the plants every fri #home');
    expect(text('[data-quick-hint]')).toContain('#list');
    expect(button('Add task')).toBeDefined();

    await act(async () => modeButton('Event')!.click());
    await type(input, 'TODO: Water the plants every fri #home');
    expect(modeButton('Task')?.getAttribute('aria-pressed')).toBe('true');
    expect(text('[data-quick-title]')).toBe('Water the plants');
    expect(text('[data-quick-list]')).toBe('List: Home');
    expect(text('[data-quick-repeat]')).toContain('Repeat:');

    // Event, with the prefix there: it goes, or the line would stay a task.
    await act(async () => modeButton('Event')!.click());
    expect(modeButton('Event')?.getAttribute('aria-pressed')).toBe('true');
    expect(input.value).toBe('Water the plants every fri #home');
  });

  it('previews title, No date, list, repeat, reminders and priority, and announces them for screen readers', async () => {
    vi.useFakeTimers();
    try {
      const input = await open();
      await act(async () => modeButton('Task')!.click());
      await type(input, 'Buy milk #nope !!');
      expect(text('[data-quick-title]')).toBe('Buy milk');
      expect(text('[data-quick-due]')).toBe('No date');
      expect(text('[data-quick-list]')).toBe('No list called "nope": using Tasks');
      expect(text('[data-quick-priority]')).toBe('Priority: High');

      await act(async () => {
        vi.advanceTimersByTime(700);
      });
      const live = document.querySelector('[aria-live="polite"]')?.textContent ?? '';
      expect(live).toContain('Buy milk');
      expect(live).toContain('No date');
      expect(live).toContain('No list called "nope": using Tasks');
      expect(live).toContain('Priority: High');
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves via quickAddTask, toasts the list name and closes; keeps open with text on failure', async () => {
    const input = await open();
    await type(input, 'task: Water plants every fri #home !1d !!');
    await act(async () => button('Add task')!.click());
    expect(addTask).toHaveBeenCalledOnce();
    const [title, listId, due, more] = addTask.mock.calls[0] as unknown as [string, string, Date, { dueAllDay: boolean; priority: number; alarms: number[]; rrule?: { freq: string; byDay?: string[] } }];
    expect(title).toBe('Water plants');
    expect(listId).toBe('a|home');
    expect(due).toBeInstanceOf(Date);
    expect(more).toMatchObject({ dueAllDay: true, priority: 1, alarms: [1440], rrule: { freq: 'WEEKLY', byDay: ['FR'] } });
    expect(useUi.getState().toasts.at(-1)).toMatchObject({ message: 'Added to Home', kind: 'success' });
    expect(document.getElementById('quick-add-event-input')).toBeNull();

    // Failure keeps dialog open with the text intact, and reopens on Event mode.
    addTask.mockResolvedValueOnce(false);
    await act(async () => openQuickAddEvent());
    expect(modeButton('Event')?.getAttribute('aria-pressed')).toBe('true');
    const input2 = document.getElementById('quick-add-event-input') as HTMLInputElement;
    await type(input2, 'to-do: Call clinic');
    await act(async () => button('Add task')!.click());
    expect(document.getElementById('quick-add-event-input')).not.toBeNull();
    expect(input2.value).toBe('to-do: Call clinic');
  });

  it('opens the prefilled task editor on More options', async () => {
    const input = await open();
    await type(input, 'todo: Pay bills every 1st #home !!');
    await act(async () => button('More options')!.click());
    expect(newTask).toHaveBeenCalledOnce();
    expect(newTask.mock.calls[0][0]).toMatchObject({ title: 'Pay bills', priority: 1, rrule: { freq: 'MONTHLY', byMonthDay: [1] } });
    expect(newTask.mock.calls[0][1]).toBe('a|home');
    expect(newTask.mock.calls[0][2]).toEqual({ typed: true });
    expect(document.getElementById('quick-add-event-input')).toBeNull();
  });
});

describe('Quick add event on a keyboard phone', () => {
  const real = window.matchMedia;
  let tiny = false;
  beforeEach(() => {
    tiny = false;
    window.matchMedia = ((query: string) => ({ matches: /device-width/.test(query) || (tiny && /max-height: 220px/.test(query)), media: query, addEventListener() {}, removeEventListener() {} })) as never;
    useKeyboardUiState.setState({ typed: true });
  });
  afterEach(() => {
    window.matchMedia = real;
    useKeyboardUiState.setState({ typed: false });
  });
  const tab = async (input: HTMLInputElement) => {
    await act(async () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
  };

  it('Tab goes from calendar to calendar, and the event is added to the one chosen', async () => {
    const input = await open();
    // Nothing to add yet: Tab chooses nothing.
    await tab(input);
    await type(input, 'Lunch tomorrow noon');
    expect(text('[data-quick-calendar]')).toContain('Calendar: Personal (default)');
    await tab(input);
    expect(text('[data-quick-calendar]')).toContain('Calendar: Work');
    await act(async () => addButton().click());
    expect((save.mock.calls[0] as unknown[])[2]).toBe('a|work');
  });

  it('a calendar named with # is not changed by Tab', async () => {
    const input = await open();
    await type(input, 'Lunch tomorrow noon #personal');
    await tab(input);
    expect(text('[data-quick-calendar]')).toContain('Calendar: Personal');
  });

  it('Tab goes from task list to task list in task mode, and adds to the chosen list', async () => {
    useData.setState({
      calendars: [cal('a|personal', 'Personal', '#336699'), list('a|tasks', 'Tasks', '#2d772a'), list('a|home', 'Home', '#b45309')],
    });
    const input = await open();
    await type(input, 'todo: Buy soap');
    expect(text('[data-quick-list]')).toContain('List: Tasks (default)');
    await tab(input);
    expect(text('[data-quick-list]')).toContain('List: Home');
    await act(async () => button('Add task')!.click());
    expect(addTask.mock.calls[0][1]).toBe('a|home');
  });

  it('switches between event and task with one small button in the line, where the preview needs the room', async () => {
    useData.setState({ calendars: [cal('a|personal', 'Personal', '#336699'), list('a|tasks', 'Tasks', '#2d772a')] });
    const input = await open();
    const small = () => document.querySelector<HTMLButtonElement>('[data-quick-switch]')!;
    expect(document.querySelector('[role=dialog] [role=group]')).toBeNull();
    expect(small().getAttribute('aria-label')).toBe('Type: Event');
    await type(input, 'Buy soap');
    await act(async () => small().click());
    expect(small().getAttribute('aria-label')).toBe('Type: Task');
    expect(text('[data-quick-list]')).toContain('List: Tasks');
    expect(document.activeElement).toBe(input);
    // Back to an event, also when the words asked for a task.
    await type(input, 'todo: Buy soap');
    await act(async () => small().click());
    expect(input.value).toBe('Buy soap');
    expect(text('[data-quick-calendar]')).toContain('Calendar: Personal');
  });

  it('leaves the buttons out under an on-screen keyboard, for the preview', async () => {
    tiny = true;
    const input = await open();
    await type(input, 'Lunch tomorrow noon');
    expect(button('Add event')).toBeUndefined();
    await act(async () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await act(async () => input.form?.requestSubmit?.());
    expect(save).toHaveBeenCalled();
  });
});
