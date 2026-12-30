// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useNow } from './useNow';

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 9, 14, 9, 0, 30));
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.useRealTimers();
});

function ClockProbe({ id, whileHidden }: { id: number; whileHidden?: boolean }) {
  const now = useNow(60000, whileHidden);
  return h('span', { 'data-probe': id }, `${now.getHours()}:${now.getMinutes()}`);
}

describe('useNow shared clock', () => {
  it('shares one timer and one visibilitychange listener across N subscribers and cleans up when all unmount', () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const before = vi.getTimerCount();

    act(() => root!.render(h('div', null, ...Array.from({ length: 20 }, (_, i) => h(ClockProbe, { key: i, id: i })))));

    expect(vi.getTimerCount()).toBe(before + 1);
    expect(addSpy.mock.calls.filter(([e]) => e === 'visibilitychange')).toHaveLength(1);
    expect(document.querySelector('[data-probe="0"]')!.textContent).toBe('9:0');

    // Advances to the minute boundary (30s): all 20 update together.
    act(() => void vi.advanceTimersByTime(30000));
    expect(document.querySelector('[data-probe="0"]')!.textContent).toBe('9:1');
    expect(document.querySelector('[data-probe="19"]')!.textContent).toBe('9:1');

    // Unmounting all clears the shared timer and visibilitychange listener.
    act(() => root!.unmount());
    root = null;
    expect(vi.getTimerCount()).toBe(before);
    expect(removeSpy.mock.calls.filter(([e]) => e === 'visibilitychange')).toHaveLength(1);

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it('goes on for the title of a tab in the background, when asked to', () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => root!.render(h('div', null, h(ClockProbe, { id: 1, whileHidden: true }), h(ClockProbe, { id: 2 }))));
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    act(() => void vi.advanceTimersByTime(10 * 60000));
    expect(document.querySelector('[data-probe="1"]')!.textContent).toBe('9:10');
    expect(document.querySelector('[data-probe="2"]')!.textContent).toBe('9:0');
    visibility.mockRestore();
  });

  it('stands still while the page is hidden, and is right at once when it is back', () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const turn = (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
    };
    const shown = () => document.querySelector('[data-probe="1"]')!.textContent;
    const before = vi.getTimerCount();
    act(() => root!.render(h(ClockProbe, { id: 1 })));
    turn('hidden');
    expect(vi.getTimerCount()).toBe(before);
    act(() => void vi.advanceTimersByTime(10 * 60000));
    expect(shown()).toBe('9:0');
    turn('visible');
    expect(shown()).toBe('9:10');
    // On the minute again, and one timer only.
    act(() => void vi.advanceTimersByTime(30000));
    expect(shown()).toBe('9:11');
    act(() => void vi.advanceTimersByTime(60000));
    expect(shown()).toBe('9:12');
    expect(vi.getTimerCount()).toBe(before + 1);
    visibility.mockRestore();
  });
});
