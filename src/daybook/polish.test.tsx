// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement as h, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Occurrence } from '@/lib/ical/types';
import { useData, type Calendar } from '@/store/data';
import { useOutbox, type OutboxEntry } from '@/store/outbox';
import { useSettings } from '@/store/settings';
import { LoginScreen } from './Gate';
import { OutboxDialog } from './OutboxUi';
import { EventToolDialogs } from './EventToolDialogs';
import { useEventTools } from './eventActions';
import { LocationField } from './LocationField';
import { DaybookExtras } from './ExtrasSettings';

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  moveToCalendar: vi.fn(),
  searchPlaces: vi.fn(),
  findWeatherPlaces: vi.fn(),
  weatherRoute: vi.fn(() => 'server' as const),
  install: vi.fn(),
  check: vi.fn(),
}));

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  daybookApi: { login: mocks.login, session: vi.fn() },
}));
vi.mock('./eventActions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./eventActions')>()),
  moveToCalendar: mocks.moveToCalendar,
  moveTargets: () => [{ id: 'c2', accountId: 'a', name: 'Personal', color: '#0a7268', components: ['VEVENT'], readOnly: false, visible: true, order: 1 } as Calendar],
}));
vi.mock('./places', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./places')>()),
  searchPlaces: mocks.searchPlaces,
}));
vi.mock('./weather', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./weather')>()),
  weatherRoute: mocks.weatherRoute,
  findWeatherPlaces: mocks.findWeatherPlaces,
}));
vi.mock('./appUpdate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./appUpdate')>()),
  updatesAvailable: true,
  AppUpdate: { check: mocks.check, install: mocks.install },
}));

import { UpdateRow, useAvailableUpdate } from './UpdateUi';

let root: Root | null = null;
const realRetry = useData.getState().retryChange;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.checkVisibility = () => true;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  useSettings.setState({});
  useOutbox.setState({ entries: [] });
  useEventTools.setState({ moveTarget: null, templatePicker: false });
  useAvailableUpdate.setState({ info: null });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  useData.setState({ retryChange: realRetry });
  vi.useRealTimers();
});

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('double-submit guards and abort cleanup', () => {
  it('guards UpdateRow Update button against synchronous double click', () => {
    mocks.install.mockReturnValue(new Promise(() => {}));
    useAvailableUpdate.setState({
      info: { available: true, versionName: '2.0.0', installedName: '1.0.0', url: 'https://example.com/a.apk', sha256: 'abc', size: 1000, notes: '' } as never,
    });
    act(() => root!.render(h(UpdateRow)));
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Update')!;
    act(() => {
      btn.click();
      btn.click();
    });
    expect(mocks.install).toHaveBeenCalledTimes(1);
  });

  it('guards OutboxUi EntryRow against synchronous double click', () => {
    const retryChange = vi.fn(() => new Promise<void>(() => {}));
    useData.setState({ retryChange });
    const entry: OutboxEntry = {
      id: 'e1',
      accountId: 'a',
      calendarId: 'c1',
      url: 'u1',
      kind: 'update',
      data: 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Test\r\nEND:VEVENT\r\nEND:VCALENDAR',
      state: 'failed',
      error: '400',
      at: Date.now(),
    } as OutboxEntry;
    useOutbox.setState({ entries: [entry] });
    act(() => root!.render(h(OutboxDialog, { onClose: () => {} })));
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Try again'))!;
    act(() => {
      btn.click();
      btn.click();
    });
    expect(retryChange).toHaveBeenCalledTimes(1);
  });

  it('lets the sign-in page scroll on a low screen, as the body never does', () => {
    expect(readFileSync('src/styles/index.css', 'utf8')).toMatch(/\nbody \{[^}]*overflow: hidden;/);
    act(() => root!.render(h(LoginScreen, { onSignedIn: () => {} })));
    const page = document.querySelector('main')!.parentElement!;
    // No taller than the screen, and scrolling what does not fit: centred by margins, which keep the top in reach.
    expect(page.className.split(' ')).toEqual(expect.arrayContaining(['h-full', 'overflow-y-auto']));
    expect(page.className).not.toContain('items-center');
  });

  it('guards LoginScreen against synchronous double submit', () => {
    mocks.login.mockReturnValue(new Promise(() => {}));
    act(() => root!.render(h(LoginScreen, { onSignedIn: () => {} })));
    const inputs = document.querySelectorAll<HTMLInputElement>('input');
    type(inputs[0], 'alex');
    type(inputs[1], 'secret');
    type(inputs[2], '123456');
    const form = document.querySelector('form')!;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(mocks.login).toHaveBeenCalledTimes(1);
  });

  it('guards MoveToCalendarDialog against synchronous double click and resets on completion', async () => {
    let resolveMove!: (ok: boolean) => void;
    mocks.moveToCalendar.mockImplementationOnce(() => new Promise((res) => { resolveMove = res; }));
    useEventTools.setState({ moveTarget: { key: 'k1', calendarId: 'c1', isRecurring: false } as Occurrence });
    act(() => root!.render(h(EventToolDialogs)));
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Personal'))!;
    act(() => {
      btn.click();
      btn.click();
    });
    expect(mocks.moveToCalendar).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveMove(false);
      await Promise.resolve();
    });
    // Dialog stayed open (move returned false) and busy flag was released for retry.
    mocks.moveToCalendar.mockResolvedValueOnce(true);
    await act(async () => btn.click());
    expect(mocks.moveToCalendar).toHaveBeenCalledTimes(2);
  });

  it('aborts stale weather place lookup in PlaceRow when text changes', async () => {
    let signal1: AbortSignal | undefined;
    let resolve1!: (v: { name: string; lat: number; lon: number }[]) => void;
    mocks.findWeatherPlaces.mockImplementationOnce((_q: string, signal?: AbortSignal) => {
      signal1 = signal;
      return new Promise((res) => { resolve1 = res; });
    });
    useSettings.setState({ weatherEnabled: true });
    act(() => root!.render(h(DaybookExtras)));
    const input = document.getElementById('set-weather-place') as HTMLInputElement;
    type(input, 'Spring');
    const form = input.form!;
    act(() => void form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(signal1?.aborted).toBe(false);
    // User types a new query before first resolves: first request must abort and its late result must be ignored.
    type(input, 'Springfield');
    expect(signal1?.aborted).toBe(true);
    await act(async () => {
      resolve1([{ name: 'Stale Town', lat: 1, lon: 2 }]);
      await Promise.resolve();
    });
    expect(document.body.textContent).not.toContain('Stale Town');
  });

  it('aborts in-flight LocationField searchPlaces request on unmount', () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    mocks.searchPlaces.mockImplementation((_q: string, signal: AbortSignal) => {
      capturedSignal = signal;
      return new Promise(() => {});
    });
    function Harness() {
      const [val, setVal] = useState('123 Main');
      return h(LocationField, { value: val, onChange: setVal, placeholder: 'Where', label: 'Where' });
    }
    act(() => root!.render(h(Harness)));
    const input = document.querySelector('input')!;
    act(() => input.focus());
    type(input, '123 Main St');
    act(() => void vi.advanceTimersByTime(300));
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal!.aborted).toBe(false);
    act(() => root!.unmount());
    root = null;
    expect(capturedSignal!.aborted).toBe(true);
  });
});
