// @vitest-environment jsdom
import { createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { useData, type Account, type Calendar } from '@/store/data';
import { Sidebar } from './Sidebar';

let root: Root | null = null;

beforeEach(() => {
  // A phone: the sidebar is a drawer.
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: /max-width/.test(query), media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }),
  });
  useSettings.setState({});
  useUi.setState({ sidebarOpen: true });
  document.body.innerHTML = '';
});

afterEach(() => {
  root?.unmount();
  root = null;
  useUi.setState({ sidebarOpen: false });
});

describe('The drawer on a touch screen', () => {
  it('is wide enough for 44 px days in its mini calendar, and only there', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    root.render(h(Sidebar));
    await vi.waitFor(() => expect(host.querySelector('aside')).not.toBeNull());
    const drawer = host.querySelector('aside')!;
    // 21rem less the scroller's 0.75rem on each side leaves 7 columns of 44 px on a 390 px phone (86vw = 335 px).
    expect(drawer.classList).toContain('pointer-coarse:w-[min(21rem,86vw)]');
    expect(drawer.classList).toContain('w-[min(var(--sidebar-width),86vw)]');
    const grid = drawer.querySelector('button[aria-current="date"]')!.closest('.select-none')!.parentElement!;
    expect([...grid.classList]).toEqual(['px-1', 'pb-4', 'pointer-coarse:px-0']);
  });

  it('closes on a tap on the dimmed page beside it, not on the click of the tap that opened it', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    root.render(h(Sidebar));
    await vi.waitFor(() => expect(host.querySelector('aside')).not.toBeNull());
    const backdrop = host.querySelector('aside')!.parentElement!;
    backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(useUi.getState().sidebarOpen).toBe(true);
    backdrop.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(useUi.getState().sidebarOpen).toBe(false);
  });
});

describe("a calendar's menu", () => {
  const cal = (id: string, over: Partial<Calendar> = {}): Calendar => ({ id, accountId: 'local', name: id, color: '#3366cc', components: ['VEVENT'], readOnly: false, visible: true, order: 0, ...over });
  const visible = () => useData.getState().calendars.filter((c) => c.visible).map((c) => c.id);
  beforeEach(() => useData.setState({ accounts: [{ id: 'local', kind: 'local', name: 'This device' } as Account] }));
  afterEach(() => {
    useData.setState({ accounts: [], calendars: [] });
    useUi.setState({ toasts: [] });
  });

  async function openMenu(name: string) {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    root.render(h(Sidebar));
    const button = await vi.waitFor(() => {
      const b = host.querySelector<HTMLButtonElement>(`button[aria-label$=": ${name}"]`);
      expect(b).not.toBeNull();
      return b!;
    });
    button.click();
    return vi.waitFor(() => {
      const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      expect(items.length).toBeGreaterThan(0);
      return items;
    });
  }

  it('shows one calendar only, and Undo or "Show all calendars" brings the others back', async () => {
    useData.setState({ calendars: [cal('Home'), cal('Work'), cal('Old', { visible: false })] });
    const items = await openMenu('Work');
    items.find((i) => i.textContent === 'Show only this calendar')!.click();
    expect(visible()).toEqual(['Work']);
    const toast = useUi.getState().toasts.at(-1)!;
    expect(toast.message).toBe('Showing only Work');
    toast.action!.run();
    expect(visible()).toEqual(['Home', 'Work']);
    items.find((i) => i.textContent === 'Show all calendars')!.click();
    expect(visible()).toEqual(['Home', 'Work', 'Old']);
  });

  it('says since when a subscribed calendar could not be updated', async () => {
    const feed = { subscriptionUrl: 'https://example.com/a.ics', readOnly: true };
    useData.setState({ calendars: [cal('Team', { ...feed, lastFetched: Date.now() - 3 * 86400000, fetchError: 'HTTP 404' }), cal('Club', { ...feed, lastFetched: Date.now() })] });
    const items = (await openMenu('Team')).map((i) => i.textContent);
    expect(items.some((x) => /^Not updated since .+: HTTP 404$/.test(x ?? ''))).toBe(true);
    expect(document.querySelectorAll('[aria-label^="Not updated since"]')).toHaveLength(1);
    expect(items).toContain('Show only this calendar');
    expect(items).not.toContain('Show all calendars');
  });
});
