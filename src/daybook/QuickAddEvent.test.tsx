// @vitest-environment jsdom
import { createElement as h } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useKeyboardUiState } from '@/hooks/useKeyboardUi';
import { QuickAddEventHost, openQuickAddEvent } from './QuickAddEvent';

const save = vi.hoisted(() => vi.fn((_state: unknown, _data: unknown, _calendar: string, close: () => void) => (close(), Promise.resolve(true))));
vi.mock('@/lib/actions', async (orig) => ({ ...(await orig<typeof import('@/lib/actions')>()), saveEvent: save }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

const cal = (id: string, name: string, color: string): Calendar => ({ id, accountId: 'a', name, color, components: ['VEVENT'], readOnly: false, visible: true, order: id === 'a|personal' ? 0 : 1 });

beforeEach(() => {
  save.mockClear();
  useSettings.setState({ defaultCalendarId: 'a|personal', defaultEventDuration: 60, defaultAlarms: [10], calendarAlarms: {} });
  useData.setState({ calendars: [cal('a|personal', 'Personal', '#336699'), cal('a|work', 'Work', '#aa3333')] });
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
const addButton = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add event') as HTMLButtonElement;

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

  it('leaves the buttons out under an on-screen keyboard, for the preview', async () => {
    tiny = true;
    const input = await open();
    await type(input, 'Lunch tomorrow noon');
    expect(addButton()).toBeUndefined();
    await act(async () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await act(async () => input.form?.requestSubmit?.());
    expect(save).toHaveBeenCalled();
  });
});
