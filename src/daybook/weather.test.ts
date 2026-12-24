import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDaybookMode } from './mode';
import { coarse, degrees, dayKey, ensureWeather, findWeatherPlaces, forecastDays, unitFor, useWeatherStore, weatherKind, weatherRoute, WEATHER_TTL_MS } from './weather';

const PLACE = { name: 'Tampa', lat: 27.9477, lon: -82.4584 };
const ANSWER = { days: [{ date: '2026-11-09', code: 3, hi: 15.2, lo: 8.1 }] };

function respond(body: unknown, ok = true) {
  return Promise.resolve({ ok, status: ok ? 200 : 502, json: () => Promise.resolve(body) } as Response);
}

beforeEach(() => {
  useWeatherStore.setState({ key: '', days: {}, fetchedAt: 0, failedAt: 0 });
  setDaybookMode({ enabled: true, offline: false });
});
afterEach(() => {
  vi.unstubAllGlobals();
  setDaybookMode({ enabled: false, offline: false });
});

describe('forecast reading', () => {
  it('reads the server answer and Open-Meteo itself, dropping malformed days', () => {
    expect(forecastDays(ANSWER)).toEqual(ANSWER.days);
    expect(forecastDays({ days: [{ date: 'x', hi: 1, lo: 0 }, null, { date: '2026-11-09', hi: 'a', lo: 0 }, { date: '2026-11-10', hi: 1, lo: 0, code: 1.5 }] })).toEqual([{ date: '2026-11-10', code: -1, hi: 1, lo: 0 }]);
    const raw = { daily: { time: ['2026-11-09', '2026-11-10', 'bad'], weather_code: [61, null, 0], temperature_2m_max: [15, 12, 1], temperature_2m_min: [8, null, 0] } };
    expect(forecastDays(raw)).toEqual([{ date: '2026-11-09', code: 61, hi: 15, lo: 8 }]);
    expect(forecastDays(null)).toEqual([]);
    expect(forecastDays('nonsense')).toEqual([]);
  });

  it('names the kind of weather for a WMO code', () => {
    const kinds = Object.fromEntries([0, 1, 2, 3, 45, 48, 51, 55, 61, 65, 71, 75, 80, 82, 85, 95, 99, 4, -1, 100].map((c) => [c, weatherKind(c)]));
    expect(kinds).toMatchObject({ 0: 'clear', 1: 'partly', 2: 'partly', 3: 'cloudy', 45: 'fog', 48: 'fog', 51: 'drizzle', 55: 'drizzle', 61: 'rain', 65: 'rain', 71: 'snow', 75: 'snow', 80: 'showers', 82: 'showers', 85: 'snow', 95: 'thunder', 99: 'thunder' });
    expect(kinds[4]).toBeUndefined();
    expect(kinds[-1]).toBeUndefined();
    expect(kinds[100]).toBeUndefined();
  });
});

describe('units', () => {
  it('follows the locale for automatic, and the setting otherwise', () => {
    expect(unitFor('auto', 'en-US')).toBe('f');
    expect(unitFor('auto', 'en')).toBe('f');
    expect(unitFor('auto', 'de-DE')).toBe('c');
    expect(unitFor('auto', 'de-DE')).toBe('c');
    expect(unitFor('auto', 'en-GB')).toBe('c');
    expect(unitFor('c', 'en-US')).toBe('c');
    expect(unitFor('f', 'de-DE')).toBe('f');
    expect(unitFor('auto', 'not a locale')).toBe('c');
  });

  it('converts and rounds, with no negative zero', () => {
    expect(degrees(15.2, 'f')).toBe(59);
    expect(degrees(0, 'f')).toBe(32);
    expect(degrees(-17.8, 'f')).toBe(0);
    expect(degrees(-0.2, 'c')).toBe(0);
    expect(Object.is(degrees(-0.2, 'c'), 0)).toBe(true);
    expect(degrees(8.5, 'c')).toBe(9);
  });

  it('rounds coordinates to two decimals and names a local day', () => {
    expect(coarse(27.9477)).toBe(27.95);
    expect(coarse(-82.4584)).toBe(-82.46);
    expect(dayKey(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
});

describe('where the forecast comes from', () => {
  it('is the Daybook server in the browser, and nothing offline or in a plain browser', () => {
    expect(weatherRoute()).toBe('server');
    setDaybookMode({ enabled: true, offline: true });
    expect(weatherRoute()).toBeNull();
    setDaybookMode({ enabled: false, offline: false });
    expect(weatherRoute()).toBeNull();
  });
});

describe('ensureWeather', () => {
  it('asks only the server, with coordinates rounded to two decimals, and keeps the days', async () => {
    const fetchMock = vi.fn(() => respond(ANSWER));
    vi.stubGlobal('fetch', fetchMock);
    await ensureWeather(PLACE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/daybook/weather?lat=27.95&lon=-82.46');
    expect(init.headers).toEqual({ 'x-daybook-request': '1' });
    expect(init.credentials).toBe('same-origin');
    expect(useWeatherStore.getState().days['2026-11-09']).toEqual(ANSWER.days[0]);
  });

  it('does not ask again within three hours, nor for the same place at once, but does after', async () => {
    const fetchMock = vi.fn(() => respond(ANSWER));
    vi.stubGlobal('fetch', fetchMock);
    await Promise.all([ensureWeather(PLACE), ensureWeather(PLACE)]);
    await ensureWeather({ ...PLACE, lat: 27.9501 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await ensureWeather(PLACE, Date.now() + WEATHER_TTL_MS + 1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await ensureWeather({ name: 'Elsewhere', lat: 40, lon: -74 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('fails silently: no days, and no new try for a few minutes', async () => {
    const fetchMock = vi.fn(() => Promise.reject(new Error('offline')));
    vi.stubGlobal('fetch', fetchMock);
    await expect(ensureWeather(PLACE)).resolves.toBeUndefined();
    expect(useWeatherStore.getState().days).toEqual({});
    await ensureWeather(PLACE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await ensureWeather(PLACE, Date.now() + 11 * 60 * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps an earlier answer when a later try fails, and treats an error status as a failure', async () => {
    vi.stubGlobal('fetch', vi.fn(() => respond(ANSWER)));
    await ensureWeather(PLACE);
    vi.stubGlobal('fetch', vi.fn(() => respond({}, false)));
    await ensureWeather(PLACE, Date.now() + WEATHER_TTL_MS + 1000);
    expect(useWeatherStore.getState().days['2026-11-09']).toBeDefined();
  });

  it('asks for a new place again after a failure, however fresh the answer for the last one was', async () => {
    vi.stubGlobal('fetch', vi.fn(() => respond(ANSWER)));
    await ensureWeather(PLACE);
    const elsewhere = { name: 'Elsewhere', lat: 40, lon: -74 };
    vi.stubGlobal('fetch', vi.fn(() => respond({}, false)));
    await ensureWeather(elsewhere);
    const fetchMock = vi.fn(() => respond(ANSWER));
    vi.stubGlobal('fetch', fetchMock);
    await ensureWeather(elsewhere, Date.now() + 11 * 60 * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks nothing without a place, when offline, or when no route exists', async () => {
    const fetchMock = vi.fn(() => respond(ANSWER));
    vi.stubGlobal('fetch', fetchMock);
    await ensureWeather(undefined);
    setDaybookMode({ enabled: false, offline: false });
    await ensureWeather(PLACE);
    setDaybookMode({ enabled: true, offline: false });
    vi.stubGlobal('navigator', { onLine: false });
    await ensureWeather(PLACE);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores slow stale responses or errors after a new place was requested', async () => {
    const placeA = { name: 'Alpha', lat: 10, lon: 10 };
    const placeB = { name: 'Beta', lat: 40, lon: -74 };
    let resolveA!: (res: Response) => void;
    let resolveB!: (res: Response) => void;
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('lat=10.00')) return new Promise<Response>((r) => (resolveA = r));
      return new Promise<Response>((r) => (resolveB = r));
    });
    vi.stubGlobal('fetch', fetchMock);

    const pA = ensureWeather(placeA);
    const pB = ensureWeather(placeB);
    // B finishes first.
    resolveB({ ok: true, status: 200, json: async () => ({ days: [{ date: '2026-11-09', code: 0, hi: 20, lo: 12 }] }) } as Response);
    await pB;
    expect(useWeatherStore.getState().key).toBe('40,-74');
    expect(useWeatherStore.getState().days['2026-11-09']?.hi).toBe(20);

    // Slow stale A resolves afterwards -> must not overwrite B!
    resolveA({ ok: true, status: 200, json: async () => ({ days: [{ date: '2026-11-09', code: 61, hi: 5, lo: 1 }] }) } as Response);
    await pA;
    expect(useWeatherStore.getState().key).toBe('40,-74');
    expect(useWeatherStore.getState().days['2026-11-09']?.hi).toBe(20);
  });
});

describe('findWeatherPlaces', () => {
  it('asks the server place search and keeps places with coordinates, rounded', async () => {
    const fetchMock = vi.fn(() => respond({ places: [{ label: 'Tampa, Florida', lat: 27.9477, lon: -82.4584 }, { label: 'No position', lat: null, lon: null }, { label: 'Tampa, Florida', lat: 27.95, lon: -82.46 }] }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await findWeatherPlaces('tampa')).toEqual([{ name: 'Tampa, Florida', lat: 27.95, lon: -82.46 }]);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('/api/daybook/places?q=tampa');
  });

  it('fails (rather than finding nothing) when the request fails or the server answers with an error', async () => {
    vi.stubGlobal('fetch', vi.fn(() => respond({}, false)));
    await expect(findWeatherPlaces('tampa')).rejects.toThrow();
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(findWeatherPlaces('tampa')).rejects.toThrow();
  });

  it('asks nothing for one letter or without a route', async () => {
    const fetchMock = vi.fn(() => respond({ places: [] }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await findWeatherPlaces('t')).toEqual([]);
    setDaybookMode({ enabled: false, offline: false });
    expect(await findWeatherPlaces('tampa')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
