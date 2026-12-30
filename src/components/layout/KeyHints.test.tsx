// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const quickAdd = vi.hoisted(() => vi.fn());
vi.mock('@/daybook/QuickAddEvent', () => ({ openQuickAddEvent: quickAdd }));

import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { KeyHints } from './KeyHints';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
beforeEach(async () => {
  document.body.innerHTML = '<main><button data-occ="x">Event</button></main><button id="other"></button><div id="root"></div>';
  useUi.setState({ view: 'week', shortcutsOpen: false });
  root = createRoot(document.getElementById('root')!);
  await act(async () => root.render(h(KeyHints)));
});
afterEach(() => act(() => root.unmount()));

const bar = () => document.querySelector('[data-key-hints]')!;
const button = (name: string) => [...bar().querySelectorAll('button')].find((b) => b.textContent!.includes(name))!;

describe('the line of keys under the calendar', () => {
  it('names the view and its keys, and what a key does to the event the keyboard is on', async () => {
    expect(bar().textContent).toContain('Week');
    expect(bar().textContent).toContain('J K select');
    await act(async () => document.querySelector<HTMLElement>('[data-occ]')!.focus());
    expect(bar().textContent).toContain('E edit');
    expect(bar().textContent).not.toContain('J K select');
    await act(async () => document.getElementById('other')!.focus());
    expect(bar().textContent).toContain('J K select');
  });

  it('names the arrows in the year, which turn its page', async () => {
    await act(async () => useUi.setState({ view: 'year' }));
    expect(bar().textContent).toContain('← → page');
  });

  it('works for a finger too', async () => {
    await act(async () => button('N add').click());
    expect(quickAdd).toHaveBeenCalled();
    useSettings.setState({ tasksPanelOpen: false });
    await act(async () => button('G tasks').click());
    expect(useSettings.getState().tasksPanelOpen).toBe(true);
    useSettings.setState({ tasksPanelOpen: false });
    await act(async () => button('? keys').click());
    expect(useUi.getState().shortcutsOpen).toBe(true);
    await act(async () => button('Week').click());
    const month = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((x) => x.textContent!.startsWith('Month'))!;
    await act(async () => month.click());
    expect(useUi.getState().view).toBe('month');
  });
});
