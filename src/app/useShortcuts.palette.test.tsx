// @vitest-environment jsdom
// The command palette is a layer of its own: the calendar's keys wait for it, and the page behind is out of reach.
import { createElement as h, useEffect } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPaletteHost, openCommandPalette } from '@/components/CommandPalette';
import { isPaletteOpen } from '@/components/paletteState';
import { useData } from '@/store/data';
import { useUi } from '@/store/ui';
import { useShortcuts } from './useShortcuts';

const actions = vi.hoisted(() => ({ startNewEvent: vi.fn(), openNewTask: vi.fn(), openEditEvent: vi.fn(), deleteOccurrence: vi.fn(() => Promise.resolve()) }));
vi.mock('@/lib/actions', () => actions);
vi.mock('@/lib/autoSync', () => ({ refreshNow: vi.fn(() => Promise.resolve()) }));
vi.mock('@/daybook/QuickAddEvent', () => ({ openQuickAddEvent: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let listening = false;

function Probe() {
  useShortcuts();
  useEffect(() => {
    listening = true;
    return () => void (listening = false);
  }, []);
  return h(CommandPaletteHost);
}

const press = (key: string, init: KeyboardEventInit = {}) => act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })));

beforeEach(async () => {
  actions.startNewEvent.mockClear();
  useData.setState({ calendars: [] });
  useUi.setState({ quickCreate: null, popover: null, settings: null, searchOpen: false });
  document.body.innerHTML = '<div id="page"><button id="opener">Opener</button></div><div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
  await act(async () => root!.render(h(Probe)));
  await vi.waitFor(() => expect(listening).toBe(true));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

describe('with the command palette open', () => {
  it('does not let a letter reach the calendar behind it, also with the focus on its close button', async () => {
    await act(async () => openCommandPalette());
    expect(isPaletteOpen()).toBe(true);
    document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.focus();
    await press('n');
    await press('ArrowRight');
    expect(actions.startNewEvent).not.toHaveBeenCalled();
  });

  it('makes the page behind inert, and gives it back when it closes', async () => {
    await act(async () => openCommandPalette());
    // The app's root and the page beside it, not the palette (a child of the body of its own).
    expect(document.getElementById('root')!.hasAttribute('inert')).toBe(true);
    expect(document.getElementById('page')!.hasAttribute('inert')).toBe(true);
    expect(document.querySelector('[role="dialog"]')!.closest('[inert]')).toBeNull();
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
    expect(isPaletteOpen()).toBe(false);
    expect(document.querySelector('[inert]')).toBeNull();
    await press('n');
    expect(actions.startNewEvent).toHaveBeenCalledTimes(1);
  });
});
