// Daybook: weather under each day (opt-in, off by default).
//
// Data is Open-Meteo's daily forecast (no key). The browser never asks a
// weather service itself: on a Daybook server it asks the server
// (/api/daybook/weather), which keeps the answer for 3 hours and sends only
// coordinates rounded to two decimals. The Android app has no relay (it talks
// to Fastmail directly); like the address search it asks the service itself,
// through the same plain request. A plain browser build with no Daybook server
// has neither, so the feature is not offered there. A failure is silent: no
// weather is shown, and it is tried again later.
import { create } from 'zustand';
import { daybookMode } from '@/daybook/mode';
import { photonPlaces } from '@/daybook/places';
import { isNative } from '@/lib/platform';

export interface WeatherPlace {
  name: string;
  lat: number;
  lon: number;
}

/** One day of the forecast, in °C. */
export interface WeatherDay {
  /** YYYY-MM-DD, the day at the place. */
  date: string;
  /** WMO weather code; -1 when it is not known. */
  code: number;
  hi: number;
  lo: number;
}

const OPEN_METEO = 'https://api.open-meteo.com/v1/forecast';
const PHOTON = 'https://photon.komoot.io/api/';
/** A forecast is used this long before it is asked for again. */
export const WEATHER_TTL_MS = 3 * 60 * 60 * 1000;
/** After a failure nothing is asked for this long. */
const RETRY_MS = 10 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Coordinates rounded to two decimals (about a kilometre): a town, not a house. */
export function coarse(n: number): number {
  return Math.round(n * 100) / 100;
}

/** How the forecast is reached from here, or none: the server on a Daybook server, the service itself in the Android app. */
export function weatherRoute(): 'server' | 'direct' | null {
  const mode = daybookMode();
  if (mode.enabled) return mode.offline ? null : 'server';
  return isNative ? 'direct' : null;
}

/** Open-Meteo's daily answer (or the server's `days`) as days; malformed entries are left out. */
export function forecastDays(answer: unknown): WeatherDay[] {
  const direct = (answer as { days?: unknown })?.days;
  if (Array.isArray(direct)) {
    return direct
      .filter((d): d is WeatherDay => !!d && typeof d.date === 'string' && DATE_RE.test(d.date) && Number.isFinite(d.hi) && Number.isFinite(d.lo))
      .map((d) => ({ date: d.date, code: Number.isInteger(d.code) ? d.code : -1, hi: d.hi, lo: d.lo }));
  }
  const daily = (answer as { daily?: Record<string, unknown[]> })?.daily;
  const time = Array.isArray(daily?.time) ? daily.time.slice(0, 40) : [];
  const out: WeatherDay[] = [];
  time.forEach((date, i) => {
    const hi = daily?.temperature_2m_max?.[i];
    const lo = daily?.temperature_2m_min?.[i];
    const code = daily?.weather_code?.[i];
    if (typeof date !== 'string' || !DATE_RE.test(date) || typeof hi !== 'number' || typeof lo !== 'number' || !Number.isFinite(hi) || !Number.isFinite(lo)) return;
    out.push({ date, code: typeof code === 'number' && Number.isInteger(code) ? code : -1, hi, lo });
  });
  return out;
}

export type WeatherKind = 'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'showers' | 'snow' | 'thunder';

/** The kind of weather a WMO code stands for; none for a code that is not known. */
export function weatherKind(code: number): WeatherKind | undefined {
  if (code === 0) return 'clear';
  if (code === 1 || code === 2) return 'partly';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 51 && code <= 57) return 'drizzle';
  if (code >= 61 && code <= 67) return 'rain';
  if (code >= 71 && code <= 77) return 'snow';
  if (code >= 80 && code <= 82) return 'showers';
  if (code === 85 || code === 86) return 'snow';
  if (code >= 95 && code <= 99) return 'thunder';
  return undefined;
}

/** Fahrenheit for the regions that use it (the US and a few others), Celsius elsewhere. */
export function unitFor(setting: 'auto' | 'f' | 'c', locale: string): 'f' | 'c' {
  if (setting === 'f' || setting === 'c') return setting;
  try {
    const region = new Intl.Locale(locale).maximize().region ?? '';
    return ['US', 'BS', 'BZ', 'KY', 'PW', 'LR', 'FM', 'MH', 'PR', 'GU', 'VI'].includes(region) ? 'f' : 'c';
  } catch {
    return 'c';
  }
}

/** A temperature in °C as a whole number in the unit. */
export function degrees(celsius: number, unit: 'f' | 'c'): number {
  const v = unit === 'f' ? (celsius * 9) / 5 + 32 : celsius;
  // No "-0".
  return Math.round(v) || 0;
}

/** YYYY-MM-DD of a local day. */
export function dayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---- the forecast ----

interface WeatherState {
  /** The place the days are for. */
  key: string;
  days: Record<string, WeatherDay>;
  fetchedAt: number;
  failedAt: number;
}

export const useWeatherStore = create<WeatherState>(() => ({ key: '', days: {}, fetchedAt: 0, failedAt: 0 }));

let inFlight: { key: string; promise: Promise<void> } | null = null;
let requestSeq = 0;

async function fetchForecast(place: WeatherPlace, route: 'server' | 'direct'): Promise<WeatherDay[]> {
  const lat = coarse(place.lat).toFixed(2);
  const lon = coarse(place.lon).toFixed(2);
  if (route === 'server') {
    const res = await fetch(`/api/daybook/weather?lat=${lat}&lon=${lon}`, { credentials: 'same-origin', headers: { 'x-daybook-request': '1' } });
    if (!res.ok) throw new Error(`weather ${res.status}`);
    return forecastDays(await res.json());
  }
  const url = `${OPEN_METEO}?latitude=${lat}&longitude=${lon}&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&past_days=7&forecast_days=14`;
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) throw new Error(`weather ${res.status}`);
  return forecastDays(await res.json());
}

/** Loads the forecast for `place` unless there is a fresh one (or a try just failed). Never rejects. */
export function ensureWeather(place: WeatherPlace | undefined, now = Date.now()): Promise<void> {
  const route = weatherRoute();
  if (!place || !route || (typeof navigator !== 'undefined' && navigator.onLine === false)) return Promise.resolve();
  const key = `${coarse(place.lat)},${coarse(place.lon)}`;
  const s = useWeatherStore.getState();
  if (s.key === key && now - s.fetchedAt < WEATHER_TTL_MS) {
    if (inFlight && inFlight.key !== key) {
      requestSeq++;
      inFlight = null;
    }
    return Promise.resolve();
  }
  if (s.key === key && now - s.failedAt < RETRY_MS) return Promise.resolve();
  if (inFlight?.key === key) return inFlight.promise;
  const seq = ++requestSeq;
  const promise = fetchForecast(place, route)
    .then((list) => {
      if (seq !== requestSeq) return;
      useWeatherStore.setState({ key, days: Object.fromEntries(list.map((d) => [d.date, d])), fetchedAt: Date.now(), failedAt: 0 });
    })
    .catch(() => {
      if (seq !== requestSeq) return;
      // Silent: no weather is shown. Days already there for this place stay.
      useWeatherStore.setState((st) => ({ key, ...(st.key === key ? {} : { days: {}, fetchedAt: 0 }), failedAt: Date.now() }));
    })
    .finally(() => {
      if (inFlight?.promise === promise) inFlight = null;
    });
  inFlight = { key, promise };
  return promise;
}

// ---- finding the place ----

/** Towns and ZIP codes matching `query`, with coordinates, through the server's place search (the Android app asks Photon itself). */
export async function findWeatherPlaces(query: string, signal?: AbortSignal): Promise<WeatherPlace[]> {
  const q = query.trim();
  const route = weatherRoute();
  if (q.length < 2 || !route) return [];
  const out: WeatherPlace[] = [];
  if (route === 'server') {
    const res = await fetch(`/api/daybook/places?q=${encodeURIComponent(q)}`, { credentials: 'same-origin', signal });
    if (!res.ok) throw new Error(`Place search failed: HTTP ${res.status}`);
    const body = (await res.json()) as { places?: { label?: unknown; lat?: unknown; lon?: unknown }[] };
    for (const p of Array.isArray(body.places) ? body.places : []) {
      if (typeof p.label === 'string' && typeof p.lat === 'number' && typeof p.lon === 'number' && Number.isFinite(p.lat) && Number.isFinite(p.lon)) {
        out.push({ name: p.label.slice(0, 120), lat: coarse(p.lat), lon: coarse(p.lon) });
      }
    }
  } else {
    const res = await fetch(`${PHOTON}?q=${encodeURIComponent(q)}&limit=6&lang=en`, { credentials: 'omit', signal });
    if (!res.ok) throw new Error(`Place search failed: HTTP ${res.status}`);
    const features = ((await res.json()) as { features?: { geometry?: { coordinates?: unknown } }[] }).features ?? [];
    for (const f of features.slice(0, 8)) {
      const [lon, lat] = Array.isArray(f.geometry?.coordinates) ? (f.geometry.coordinates as unknown[]) : [];
      const label = photonPlaces({ features: [f] })[0]?.label;
      if (label && typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon)) out.push({ name: label, lat: coarse(lat), lon: coarse(lon) });
    }
  }
  // The same label twice is one choice.
  return out.filter((p, i) => out.findIndex((o) => o.name === p.name) === i);
}
