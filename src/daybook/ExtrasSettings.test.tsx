// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { DaybookExtras } from './ExtrasSettings';
import { useContacts } from './contacts';
import { setDaybookMode } from './mode';

let root: Root | null = null;

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
});
beforeEach(() => {
  setDaybookMode({ enabled: true, offline: false });
  useSettings.setState({ language: 'en', weatherEnabled: false, weatherPlace: undefined, weatherUnit: 'auto' });
  useData.setState({ calendars: [], objects: {}, hydrated: true, accounts: [{ id: 'fm', kind: 'caldav', name: 'Fastmail', serverUrl: 'https://caldav.fastmail.com', managed: true }] as never });
  useContacts.setState({ contacts: [], fetchedAt: Date.now(), loaded: true });
});
afterEach(() => {
  vi.unstubAllGlobals();
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
  setDaybookMode({ enabled: false, offline: false });
  useData.setState({ calendars: [], objects: {}, accounts: [] });
});

function show() {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root!.render(h(DaybookExtras)));
}
const toggle = (label: string) => [...document.querySelectorAll<HTMLElement>('[role=switch]')].find((el) => document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent === label)!;
const click = (el: Element) => flushSync(() => (el as HTMLElement).click());

describe('Birthdays and weather settings', () => {
  it('has both off by default', () => {
    show();
    expect(toggle('Birthdays from contacts')!.getAttribute('aria-checked')).toBe('false');
    expect(toggle('Weather in day headings')!.getAttribute('aria-checked')).toBe('false');
    expect(document.body.textContent).not.toContain('Fahrenheit');
  });

  it('adds the birthdays calendar when switched on and removes it when switched off', async () => {
    show();
    click(toggle('Birthdays from contacts')!);
    expect(useData.getState().calendars.filter((c) => c.birthdays)).toHaveLength(1);
    expect(toggle('Birthdays from contacts')!.getAttribute('aria-checked')).toBe('true');
    // No birthdays among the contacts yet: it says so.
    expect(document.body.textContent).toContain('No birthdays found in your contacts yet.');
    click(toggle('Birthdays from contacts')!);
    await vi.waitFor(() => expect(useData.getState().calendars.filter((c) => c.birthdays)).toHaveLength(0));
  });

  it('does not offer birthdays without a Fastmail account, and adds no calendar', () => {
    useData.setState({ accounts: [{ id: 'a', kind: 'caldav', name: 'Radicale', serverUrl: 'http://127.0.0.1:5232' }] as never });
    show();
    expect(document.body.textContent).not.toContain('Birthdays from contacts');
    expect(useData.getState().calendars.filter((c) => c.birthdays)).toHaveLength(0);
    expect(document.body.textContent).toContain('Weather in day headings');
  });

  it('says the lookup failed (not "no place") when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
    useSettings.setState({ weatherEnabled: true });
    show();
    const input = document.querySelector<HTMLInputElement>('#set-weather-place')!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    flushSync(() => {
      set.call(input, 'tampa');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    flushSync(() => (document.querySelector('form') as HTMLFormElement).requestSubmit());
    await vi.waitFor(() => expect(document.body.textContent).toContain("Couldn't look up places. Check your connection."));
    expect(document.body.textContent).not.toContain('No place found for that.');
  });

  it('switches the weather on and asks where', () => {
    show();
    click(toggle('Weather in day headings')!);
    expect(useSettings.getState().weatherEnabled).toBe(true);
    expect(document.querySelector('#set-weather-place')).toBeTruthy();
    expect(document.querySelector<HTMLSelectElement>('#set-weather-unit')!.value).toBe('auto');
  });

  it('finds a place through the server and keeps its rounded coordinates', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ places: [{ label: 'Tampa, Florida', lat: 27.9477, lon: -82.4584 }] }) } as Response));
    vi.stubGlobal('fetch', fetchMock);
    useSettings.setState({ weatherEnabled: true });
    show();
    const input = document.querySelector<HTMLInputElement>('#set-weather-place')!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    flushSync(() => {
      set.call(input, 'tampa');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    flushSync(() => (document.querySelector('form') as HTMLFormElement).requestSubmit());
    await vi.waitFor(() => expect(document.querySelector('ul[aria-label="Place"] button')).toBeTruthy());
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('/api/daybook/places?q=tampa');
    click(document.querySelector('ul[aria-label="Place"] button')!);
    expect(useSettings.getState().weatherPlace).toEqual({ name: 'Tampa, Florida', lat: 27.95, lon: -82.46 });
  });

  it('says so when no place matches', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ places: [] }) } as Response)));
    useSettings.setState({ weatherEnabled: true });
    show();
    const input = document.querySelector<HTMLInputElement>('#set-weather-place')!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    flushSync(() => {
      set.call(input, 'zzzz');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    flushSync(() => (document.querySelector('form') as HTMLFormElement).requestSubmit());
    await vi.waitFor(() => expect(document.body.textContent).toContain('No place found for that.'));
  });

  it('cannot be switched on where the weather cannot be reached, and says why', () => {
    setDaybookMode({ enabled: false, offline: false });
    useSettings.setState({ weatherEnabled: true });
    show();
    const sw = toggle('Weather in day headings')!;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect((sw as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).toContain('Weather is not available here.');
    expect(document.querySelector('#set-weather-place')).toBeNull();
  });
});
