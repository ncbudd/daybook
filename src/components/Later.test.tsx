// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUi } from '@/store/ui';
import { Later } from './Later';

const Screens = () => h('p', null, 'the screens');

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  document.body.innerHTML = '<div id="root"></div>';
  host = document.getElementById('root')!;
  root = createRoot(host);
  useUi.setState({ toasts: [] });
});

afterEach(() => {
  root.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const toasts = () => useUi.getState().toasts.filter((x) => x.tag === 'later-screens');

describe('Later', () => {
  it('shows the screens once they are there', async () => {
    let arrive = (_: typeof Screens) => {};
    const load = vi.fn(() => new Promise<typeof Screens>((resolve) => (arrive = resolve)));
    root.render(h(Later, { load }));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(host.textContent).toBe('');
    arrive(Screens);
    await vi.waitFor(() => expect(host.textContent).toBe('the screens'));
    expect(toasts()).toEqual([]);
  });

  it('tries again when they did not arrive, without a word if that works', async () => {
    const load = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(Screens);
    root.render(h(Later, { load }));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(host.textContent).toBe('the screens'));
    expect(toasts()).toEqual([]);
  });

  it('offers a reload that stays until it is answered when they do not arrive at all', async () => {
    const load = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    root.render(h(Later, { load }));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(3);
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatchObject({ kind: 'error', action: { label: 'Reload' } });
  });

  it('stops trying when the calendar is gone', async () => {
    const load = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    root.render(h(Later, { load }));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    flushSync(() => root.render(null));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(1);
    expect(toasts()).toEqual([]);
  });
});

describe('the screens that load later', () => {
  it('include one asked for before they were there', async () => {
    vi.useRealTimers();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    });
    useUi.getState().setShortcutsOpen(true);
    root.render(h(Later));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull(), { timeout: 20_000 });
    useUi.getState().setShortcutsOpen(false);
  }, 30_000);
});
