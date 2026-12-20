// @vitest-environment jsdom
import { StrictMode, createElement as h } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { CommandPaletteHost, openCommandPalette } from './CommandPalette';

vi.mock('@/lib/actions', () => ({ startNewEvent: vi.fn(), openNewTask: vi.fn() }));
vi.mock('@/daybook/QuickAddEvent', () => ({ openQuickAddEvent: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

const cal = (id: string, name: string, visible = true): Calendar => ({ id, accountId: 'a', name, color: '#336699', components: ['VEVENT'], readOnly: false, visible, order: 0 });

beforeEach(() => {
  useSettings.setState({ customDays: 4 });
  useData.setState({ calendars: [cal('a|home', 'Home')] });
  useUi.setState({ view: 'week', date: new Date(2026, 10, 4) });
  document.body.innerHTML = '<button id="opener">Opener</button><div id="root"></div>';
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

async function open() {
  (document.getElementById('opener') as HTMLElement).focus();
  root = createRoot(document.getElementById('root')!);
  await act(async () => root!.render(h(CommandPaletteHost)));
  await act(async () => openCommandPalette());
  return document.querySelector<HTMLInputElement>('[role="combobox"]')!;
}

const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
const key = (el: Element, k: string, init: KeyboardEventInit = {}) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })));
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('CommandPalette', () => {
  it('opens as a dialog with a combobox and a listbox, the field focused', async () => {
    const input = await open();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-label')).toBe('Command palette');
    expect(document.activeElement).toBe(input);
    const list = document.querySelector('[role="listbox"]')!;
    expect(input.getAttribute('aria-controls')).toBe(list.id);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(options().length).toBeGreaterThan(10);
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)).toBe(options()[0]);
    expect(options()[0].getAttribute('aria-selected')).toBe('true');
  });

  it('filters as you type and runs the highlighted command with Enter', async () => {
    const input = await open();
    await type(input, 'month');
    expect(options().map((o) => o.textContent)).toEqual(['Month viewM', 'Search for "month"']);
    await key(input, 'Enter');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await vi.waitFor(() => expect(useUi.getState().view).toBe('month'));
  });

  it('moves the highlight with the arrow keys and keeps it inside the list', async () => {
    const input = await open();
    await key(input, 'ArrowDown');
    expect(options()[1].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[1].id);
    await key(input, 'ArrowUp');
    await key(input, 'ArrowUp');
    expect(options()[0].getAttribute('aria-selected')).toBe('true');
    await key(input, 'End', { ctrlKey: true });
    expect(options().at(-1)!.getAttribute('aria-selected')).toBe('true');
  });

  it('offers the date typed, and goes there', async () => {
    const input = await open();
    await type(input, 'dec 12 2027');
    expect(options()[0].textContent).toContain('Go to Sun, Dec 12, 2027');
    await key(input, 'Enter');
    await vi.waitFor(() => expect(useUi.getState().date.getFullYear()).toBe(2027));
    expect(useUi.getState().date.getMonth()).toBe(11);
  });

  it('hides and shows a calendar', async () => {
    const input = await open();
    await type(input, 'hide home');
    await key(input, 'Enter');
    await vi.waitFor(() => expect(useData.getState().calendars[0].visible).toBe(false));
  });

  it('says so when nothing matches', async () => {
    const input = await open();
    await type(input, 'q');
    await type(input, 'qqzzxx');
    expect(options().filter((o) => !o.textContent!.startsWith('Search'))).toHaveLength(0);
    await type(input, 'zz');
    expect(document.querySelector('[role="listbox"]')!.textContent).toContain('Search for "zz"');
  });

  it('closes with Escape and gives the focus back', async () => {
    const input = await open();
    await key(input, 'Escape');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(document.getElementById('opener'));
  });

  it('gives the focus back also when strict mode runs its effects twice', async () => {
    (document.getElementById('opener') as HTMLElement).focus();
    root = createRoot(document.getElementById('root')!);
    await act(async () => root!.render(h(StrictMode, null, h(CommandPaletteHost))));
    await act(async () => openCommandPalette());
    const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
    expect(document.activeElement).toBe(input);
    await key(input, 'Escape');
    expect(document.activeElement).toBe(document.getElementById('opener'));
  });

  it('closes with the close button and with a click on the backdrop', async () => {
    await open();
    await act(async () => (document.querySelector('[aria-label="Close"]') as HTMLElement).click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => openCommandPalette());
    const backdrop = document.querySelector('[role="dialog"]')!.parentElement!;
    await act(async () => void backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('keeps Tab inside: between the field and the close button', async () => {
    const input = await open();
    await key(input, 'Tab');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Close');
    await key(document.activeElement!, 'Tab');
    expect(document.activeElement).toBe(input);
    await key(input, 'Tab', { shiftKey: true });
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Close');
  });

  it('gives the dialog tabIndex=-1 and closes on Escape even when focus is on the dialog or body', async () => {
    await open();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.tabIndex).toBe(-1);
    dialog.focus();
    const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    prevented.preventDefault();
    await act(async () => void window.dispatchEvent(prevented));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
