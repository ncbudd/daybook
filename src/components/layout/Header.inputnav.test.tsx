// @vitest-environment jsdom
// The header's go-to-date field, the next-event countdown and the phone menu's Year entry.
import { createElement as h } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { useKeyboardUiState } from '@/hooks/useKeyboardUi';
import type { NextEventLabel } from '@/lib/nextEvent';
import { Header } from './Header';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const next = vi.hoisted(() => ({ value: null as NextEventLabel | null }));
vi.mock('@/hooks/useNextEvent', () => ({ useNextEvent: () => next.value }));

let root: Root | null = null;
let width = 1440;

beforeEach(() => {
  width = 1440;
  next.value = null;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => {
      const max = /max-width: (\d+)px/.exec(query);
      return { matches: max ? width <= Number(max[1]) : false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false };
    },
  });
  useSettings.setState({ language: 'en', sidebarCollapsed: false, weekStartsOn: 0, tasksPanelOpen: false });
  useKeyboardUiState.setState({ finePointer: true, hardware: false, typed: false });
  useUi.setState({ view: 'month', date: new Date(2026, 10, 4), navDir: 0 });
  useUi.getState().clearNavHistory();
  document.body.innerHTML = '';
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

async function header() {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(h(Header)));
  return host.querySelector('header')!;
}

async function openPicker(bar: Element) {
  await act(async () => bar.querySelector<HTMLElement>('[data-date-picker]')!.click());
  await vi.waitFor(() => expect(document.querySelector('[data-date-jump]')).not.toBeNull());
  return document.querySelector<HTMLInputElement>('[data-date-jump]')!;
}

describe('go to date in the header', () => {
  it('has a field above the month, with a label, that goes to the typed date', async () => {
    const bar = await header();
    const input = await openPicker(bar);
    expect(input.labels?.[0]?.textContent).toBe('Go to date');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '3/14/27');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => void input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    const d = useUi.getState().date;
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2027, 2, 14]);
    await vi.waitFor(() => expect(document.querySelector('[data-date-jump]')).toBeNull());
  });
});

describe('next event in the header', () => {
  it('shows "Dentist in 25 min" beside the title on a wide screen', async () => {
    next.value = { title: 'Dentist', countdown: 'in 25 min', text: 'Dentist in 25 min' };
    const bar = await header();
    expect(bar.querySelector('[data-next-event]')?.textContent).toBe('Dentist in 25 min');
  });

  it('shows nothing when no event is coming up', async () => {
    const bar = await header();
    expect(bar.querySelector('[data-next-event]')).toBeNull();
  });

  it('is a small line under the month in the phone header', async () => {
    width = 400;
    next.value = { title: 'Dentist', countdown: 'in 25 min', text: 'Dentist in 25 min' };
    const bar = await header();
    const chip = bar.querySelector('[data-next-event]')!;
    expect(chip.textContent).toBe('Dentist in 25 min');
    expect(chip.previousElementSibling?.tagName).toBe('H1');
  });
});

describe('the phone header menu', () => {
  it('reaches the Year view, which left the bottom bar', async () => {
    width = 400;
    const bar = await header();
    await act(async () => bar.querySelector<HTMLElement>('[data-settings-return]')!.click());
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
    const year = [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')].find((i) => i.textContent === 'Year')!;
    expect(year).toBeTruthy();
    await act(async () => year.click());
    expect(useUi.getState().view).toBe('year');
  });
});
