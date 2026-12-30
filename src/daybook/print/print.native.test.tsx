// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { buildCommands } from '@/lib/commands';
import { Header } from '@/components/layout/Header';
import { PrintHost } from './PrintHost';
import { PrintView } from './PrintView';

vi.mock('@/lib/platform', async (original) => ({ ...(await original<typeof import('@/lib/platform')>()), isNative: true }));

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

let root: Root | null = null;
let width = 1440;

beforeEach(() => {
  width = 1440;
  document.body.innerHTML = '<div id="root"></div>';
  delete document.body.dataset.printing;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => {
      const max = /max-width: (\d+)px/.exec(query);
      return { matches: max ? width <= Number(max[1]) : false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false };
    },
  });
  useSettings.setState({ sidebarCollapsed: false, weekStartsOn: 1, tasksPanelOpen: false });
  useUi.setState({ view: 'month', date: new Date(2026, 11, 15) });
});

afterEach(() => {
  root?.unmount();
  root = null;
  delete document.body.dataset.printing;
});

async function openMore(bar: Element) {
  flushSync(() => bar.querySelector<HTMLElement>('[data-settings-return]')!.click());
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
  return [...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent ?? '');
}

describe('Print on native', () => {
  it('omits the print command from the command palette', () => {
    expect(buildCommands(t).find((c) => c.id === 'print')).toBeUndefined();
  });

  it('omits Print from the header menu on desktop and phone', async () => {
    const host = document.getElementById('root')!;
    root = createRoot(host);
    flushSync(() => root!.render(h(Header)));
    await vi.waitFor(() => expect(host.querySelector('header')).not.toBeNull());
    expect((await openMore(host.querySelector('header')!)).join(' ')).not.toContain('Print');

    root.unmount();
    width = 360;
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root')!);
    flushSync(() => root!.render(h(Header)));
    await vi.waitFor(() => expect(document.querySelector('header')).not.toBeNull());
    expect((await openMore(document.querySelector('header')!)).join(' ')).not.toContain('Print');
  });

  it('does not load PrintView or mount #print-root on beforeprint', async () => {
    const load = vi.fn(() => Promise.resolve(PrintView));
    root = createRoot(document.getElementById('root')!);
    flushSync(() => root!.render(h(PrintHost, { load })));
    await new Promise((r) => setTimeout(r, 20));
    expect(load).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('beforeprint'));
    expect(document.getElementById('print-root')).toBeNull();
    expect(document.body.hasAttribute('data-printing')).toBe(false);
  });
});
