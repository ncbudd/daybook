// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '@/store/settings';
import { DayWeather } from './DayWeather';
import { setDaybookMode } from './mode';
import { useWeatherStore } from './weather';

const DAY = new Date(2026, 10, 9);
const PLACE = { name: 'Tampa', lat: 27.95, lon: -82.46 };
let root: Root | null = null;

function respond(body: unknown) {
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);
}

beforeEach(() => {
  setDaybookMode({ enabled: true, offline: false });
  useSettings.setState({ language: 'en', weatherEnabled: true, weatherPlace: PLACE, weatherUnit: 'auto' });
  useWeatherStore.setState({ key: '27.95,-82.46', days: { '2026-11-09': { date: '2026-11-09', code: 61, hi: 15, lo: 8 } }, fetchedAt: Date.now(), failedAt: 0 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
  setDaybookMode({ enabled: false, offline: false });
  useWeatherStore.setState({ key: '', days: {}, fetchedAt: 0, failedAt: 0 });
  useSettings.setState({ weatherEnabled: false, weatherPlace: undefined });
});

function show(day = DAY, compact = false) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root!.render(h(DayWeather, { day, compact })));
}

describe('DayWeather', () => {
  it('shows a glyph with the high and low in Fahrenheit for a US locale, named for a screen reader', () => {
    vi.stubGlobal('fetch', vi.fn());
    show();
    const el = document.querySelector('[role=img]')!;
    expect(el.getAttribute('aria-label')).toBe('Rain, high 59°, low 46°');
    expect(el.textContent).toBe('59°/46°');
    expect(el.querySelector('svg')).toBeTruthy();
    expect(el.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows only the high in a compact heading (seven days on a phone), still naming both for a screen reader', () => {
    vi.stubGlobal('fetch', vi.fn());
    show(DAY, true);
    const el = document.querySelector('[role=img]')!;
    expect(el.textContent).toBe('59°');
    expect(el.getAttribute('aria-label')).toBe('Rain, high 59°, low 46°');
  });

  it('uses Celsius when chosen', () => {
    vi.stubGlobal('fetch', vi.fn());
    useSettings.setState({ weatherUnit: 'c' });
    show();
    expect(document.querySelector('[role=img]')!.getAttribute('aria-label')).toBe('Rain, high 15°, low 8°');
  });

  it('shows nothing when the weather is off, has no place, or has nothing for that day', () => {
    vi.stubGlobal('fetch', vi.fn());
    useSettings.setState({ weatherEnabled: false });
    show();
    expect(document.body.textContent).toBe('');
    root!.unmount();
    document.body.innerHTML = '';
    useSettings.setState({ weatherEnabled: true, weatherPlace: undefined });
    show();
    expect(document.body.textContent).toBe('');
    root!.unmount();
    document.body.innerHTML = '';
    useSettings.setState({ weatherPlace: PLACE });
    show(new Date(2026, 10, 30));
    expect(document.body.textContent).toBe('');
  });

  it('shows nothing, and asks nothing, where the weather cannot be reached from', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    setDaybookMode({ enabled: false, offline: false });
    show();
    expect(document.body.textContent).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for the forecast when it has none yet, and fills in when it arrives', async () => {
    useWeatherStore.setState({ key: '', days: {}, fetchedAt: 0, failedAt: 0 });
    const fetchMock = vi.fn(() => respond({ days: [{ date: '2026-11-09', code: 0, hi: 20, lo: 10 }] }));
    vi.stubGlobal('fetch', fetchMock);
    show();
    expect(document.body.textContent).toBe('');
    await vi.waitFor(() => expect(document.querySelector('[role=img]')).toBeTruthy());
    expect(document.querySelector('[role=img]')!.getAttribute('aria-label')).toBe('Clear, high 68°, low 50°');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('draws an unknown weather code as plain cloud and still names the temperatures', () => {
    vi.stubGlobal('fetch', vi.fn());
    useWeatherStore.setState({ days: { '2026-11-09': { date: '2026-11-09', code: -1, hi: 1, lo: -1 } } });
    show();
    expect(document.querySelector('[role=img]')!.getAttribute('aria-label')).toBe('Cloudy, high 34°, low 30°');
  });
});
