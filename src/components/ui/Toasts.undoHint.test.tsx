// @vitest-environment jsdom
import { createElement as h } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { clearUndo, undoable } from '@/lib/undoStack';
import { Toasts } from './Toasts';

const keyboard = vi.hoisted(() => ({ on: true }));
vi.mock('@/hooks/useKeyboardUi', () => ({ useKeyboardUi: () => keyboard.on }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

beforeEach(() => {
  keyboard.on = true;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }),
  });
  useSettings.setState({});
  useUi.setState({ toasts: [] });
  clearUndo();
  document.body.innerHTML = '<div id="app"></div>';
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  useUi.setState({ toasts: [] });
  clearUndo();
});

async function show() {
  const run = vi.fn();
  act(() => useUi.getState().toast('Event deleted', 'success', undoable('Event deleted', { label: 'Undo', run })));
  root = createRoot(document.getElementById('app')!);
  await act(async () => root!.render(h(Toasts)));
  return run;
}
const undoButton = () => [...document.querySelectorAll('[data-toast] button')].find((b) => b.textContent?.startsWith('Undo')) as HTMLButtonElement;

describe('the Undo toast', () => {
  it('says which key undoes, with a keyboard', async () => {
    await show();
    expect(undoButton().textContent).toMatch(/^Undo(Ctrl\+Z|⌘Z)$/);
  });

  it('says nothing about keys on a touch screen', async () => {
    keyboard.on = false;
    await show();
    expect(undoButton().textContent).toBe('Undo');
  });

  it('stays while the keyboard is on its button, also when the mouse passes over it', async () => {
    vi.useFakeTimers();
    try {
      await show();
      act(() => undoButton().focus());
      const toast = document.querySelector('[data-toast]')!;
      // React makes its enter and leave events from these two.
      act(() => void toast.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body })));
      act(() => void toast.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body })));
      act(() => void vi.advanceTimersByTime(30_000));
      expect(document.activeElement).toBe(undoButton());
      act(() => undoButton().blur());
      act(() => void vi.advanceTimersByTime(30_000));
      expect(undoButton()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('still undoes with the button, once', async () => {
    const run = await show();
    await act(async () => undoButton().click());
    expect(run).toHaveBeenCalledOnce();
    expect(useUi.getState().toasts).toHaveLength(0);
  });
});
