// @vitest-environment jsdom
// Ctrl/Cmd+Z (undo), Ctrl/Cmd+K (command palette) and Shift+G (go to date).
import { createElement as h, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { clearUndo, registerUndo, UNDO_WINDOW_MS } from '@/lib/undoStack';
import { useShortcuts } from './useShortcuts';

vi.mock('@/lib/actions', () => ({ startNewEvent: vi.fn(), openNewTask: vi.fn(), openEditEvent: vi.fn(), deleteOccurrence: vi.fn(() => Promise.resolve()) }));
vi.mock('@/lib/autoSync', () => ({ refreshNow: vi.fn(() => Promise.resolve()) }));
const palette = vi.hoisted(() => ({ openCommandPalette: vi.fn() }));
vi.mock('@/components/CommandPalette', () => palette);

let root: Root | null = null;
let listening = false;

function Probe() {
  useShortcuts();
  useEffect(() => {
    listening = true;
    return () => void (listening = false);
  }, []);
  return null;
}

function press(key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

beforeEach(async () => {
  document.body.innerHTML = '<div id="root"></div><input id="field" /><button id="date" data-date-picker>Nov</button>';
  palette.openCommandPalette.mockClear();
  clearUndo();
  useUi.setState({ toasts: [], settings: null, searchOpen: false, shortcutsOpen: false, popover: null });
  useSettings.setState({ language: 'en' });
  root = createRoot(document.getElementById('root')!);
  root.render(h(Probe));
  await vi.waitFor(() => expect(listening).toBe(true));
});

afterEach(() => {
  root?.unmount();
  root = null;
  clearUndo();
});

describe('Ctrl/Cmd+Z', () => {
  it('undoes the newest change and keeps the browser from doing its own undo', () => {
    const run = vi.fn();
    registerUndo('Event deleted', run);
    const e = press('z', { ctrlKey: true });
    expect(run).toHaveBeenCalledOnce();
    expect(e.defaultPrevented).toBe(true);
  });

  it('works with the Command key', () => {
    const run = vi.fn();
    registerUndo('Event deleted', run);
    press('z', { metaKey: true });
    expect(run).toHaveBeenCalledOnce();
  });

  it('leaves the key to the browser in a text field', () => {
    const run = vi.fn();
    registerUndo('Event deleted', run);
    const e = press('z', { ctrlKey: true }, document.getElementById('field')!);
    expect(run).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it('does nothing, and leaves the key alone, with nothing to undo or when it is too late', () => {
    expect(press('z', { ctrlKey: true }).defaultPrevented).toBe(false);
    const run = vi.fn();
    registerUndo('old', run, Date.now() - UNDO_WINDOW_MS - 1000);
    expect(press('z', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('does not redo-undo with Shift, and waits while a dialog is open', () => {
    const run = vi.fn();
    registerUndo('x', run);
    press('z', { ctrlKey: true, shiftKey: true });
    useUi.setState({ shortcutsOpen: true });
    press('z', { ctrlKey: true });
    expect(run).not.toHaveBeenCalled();
    useUi.setState({ shortcutsOpen: false });
  });
});

describe('Ctrl/Cmd+K', () => {
  it('opens the command palette, also from a field', () => {
    expect(press('k', { ctrlKey: true }).defaultPrevented).toBe(true);
    press('k', { metaKey: true }, document.getElementById('field')!);
    expect(palette.openCommandPalette).toHaveBeenCalledTimes(2);
  });

  it('does not open under a dialog', () => {
    useUi.setState({ shortcutsOpen: true });
    press('k', { ctrlKey: true });
    expect(palette.openCommandPalette).not.toHaveBeenCalled();
    useUi.setState({ shortcutsOpen: false });
  });

  it('is not the plain K key, which steps to the next period', () => {
    press('k');
    expect(palette.openCommandPalette).not.toHaveBeenCalled();
  });
});

describe('Shift+G', () => {
  it('opens the date picker of the header', () => {
    const click = vi.fn();
    document.getElementById('date')!.addEventListener('click', click);
    const e = press('G', { shiftKey: true });
    expect(click).toHaveBeenCalledOnce();
    expect(e.defaultPrevented).toBe(true);
  });

  it('leaves the plain G to the tasks panel and does not fire in a field', () => {
    const click = vi.fn();
    document.getElementById('date')!.addEventListener('click', click);
    press('g');
    press('G', { shiftKey: true }, document.getElementById('field')!);
    expect(click).not.toHaveBeenCalled();
  });
});
