// Daybook: address search for the Where field, from two sources:
//   - the US Census geocoder, for searches that start with a house number: the
//     exact address with its ZIP code ("123 main st" → 123 Main St,
//     Springfield, IL 62701), in about a third of a second;
//   - OpenStreetMap (Photon), for names and everything else, in a few seconds.
//     It often knows a street but not its house numbers, so the number typed
//     is kept on a street it returns.
// In the browser on a Daybook server both go through the server
// (/api/daybook/places), so the services see the server, not the browser; the
// Android app asks them itself (the Census geocoder through the native HTTP
// plugin, as it sends no CORS headers). Offline, or when a search fails, there
// are no results from it: the device's own suggestions still show.
import { daybookMode } from '@/daybook/mode';
import { isNative } from '@/lib/platform';
import type { PlaceSuggestion } from './contacts';

const PHOTON = 'https://photon.komoot.io/api/';
const CENSUS = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';

export interface Place {
  name: string;
  address: string;
  label: string;
  exact?: boolean;
}

/** Photon's GeoJSON as places (the same reading as server/daybook/daybook.mjs placesFrom). */
export function photonPlaces(answer: unknown): Place[] {
  const features = Array.isArray((answer as { features?: unknown[] })?.features) ? (answer as { features: unknown[] }).features.slice(0, 8) : [];
  const out: Place[] = [];
  for (const f of features as { properties?: Record<string, unknown> }[]) {
    const p = f?.properties ?? {};
    const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 120) : '');
    const street = [str(p.housenumber), str(p.street)].filter(Boolean).join(' ');
    const town = str(p.city) || str(p.town) || str(p.village) || str(p.district);
    const region = [str(p.state), str(p.postcode)].filter(Boolean).join(' ');
    const address = [street, town, region].filter(Boolean).join(', ');
    const name = str(p.name);
    const label = name && name !== street ? (address ? `${name}, ${address}` : name) : address || name;
    if (label) out.push({ name: name && name !== street ? name : '', address, label });
  }
  return out;
}

/** "W MAIN ST" → "W Main St" (as server/daybook/daybook.mjs titleCaseAddress). */
export function titleCaseAddress(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b([a-z])([a-z']*)/g, (_, a: string, b: string) => a.toUpperCase() + b)
    .replace(/\b(Ne|Nw|Se|Sw)\b/g, (m) => m.toUpperCase());
}

/** The Census geocoder's answer as places (as server/daybook/daybook.mjs censusFrom). */
export function censusPlaces(answer: unknown): Place[] {
  const matches = (answer as { result?: { addressMatches?: unknown[] } })?.result?.addressMatches;
  if (!Array.isArray(matches)) return [];
  const out: Place[] = [];
  for (const m of matches.slice(0, 4) as { matchedAddress?: unknown }[]) {
    const raw = typeof m?.matchedAddress === 'string' ? m.matchedAddress.slice(0, 200) : '';
    const parts = raw.split(',').map((x) => x.trim()).filter(Boolean);
    if (parts.length < 4) continue;
    const [street, city, state, zip] = parts;
    const address = `${titleCaseAddress(street)}, ${titleCaseAddress(city)}, ${state.toUpperCase()} ${zip}`;
    out.push({ name: '', address, label: address, exact: true });
  }
  return out;
}

/** A search that starts with a house number: "123 main st", "12b oak". */
export function looksLikeStreetAddress(q: string): boolean {
  return /^\d{1,6}[a-z]?\s+[a-z]/i.test(q.trim());
}

/**
 * Puts the house number typed on the streets OpenStreetMap returned without
 * one ("Main Street, Springfield" → "123 Main Street, Springfield"), and
 * keeps one of each address (a long street comes back once per stretch).
 */
export function withHouseNumber(places: Place[], query: string): Place[] {
  const number = looksLikeStreetAddress(query) ? /^(\d{1,6}[a-z]?)\s/i.exec(query.trim())![1] : '';
  const seen = new Set<string>();
  const out: Place[] = [];
  for (const p of places) {
    let place = p;
    if (number && !p.name && !/^\d/.test(p.address)) {
      const address = `${number} ${p.address}`;
      place = { ...p, address, label: address };
    }
    const key = place.label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(place);
  }
  return out;
}

export function toSuggestions(places: Place[]): PlaceSuggestion[] {
  return places.map((p) => {
    if (p.exact) {
      // "123 Main St" over "Springfield, IL 62701".
      const at = p.address.indexOf(', ');
      return { value: p.label, title: at > 0 ? p.address.slice(0, at) : p.address, detail: at > 0 ? p.address.slice(at + 2) : undefined, source: 'search' as const };
    }
    return { value: p.label, title: p.name || p.address, detail: p.name ? p.address : undefined, source: 'search' as const };
  });
}

async function viaServer(q: string, source: 'census' | 'photon', signal?: AbortSignal): Promise<Place[]> {
  const res = await fetch(`/api/daybook/places?q=${encodeURIComponent(q)}${source === 'census' ? '&source=census' : ''}`, { credentials: 'same-origin', signal });
  if (!res.ok) return [];
  const body = (await res.json()) as { places?: Place[] };
  return Array.isArray(body.places) ? body.places : [];
}

async function census(q: string, signal?: AbortSignal): Promise<Place[]> {
  if (!looksLikeStreetAddress(q)) return [];
  if (daybookMode().enabled && !daybookMode().offline) return viaServer(q, 'census', signal);
  if (!isNative) return [];
  const { nativeTransport } = await import('@/lib/nativeHttp');
  const res = await nativeTransport({ method: 'GET', url: `${CENSUS}?address=${encodeURIComponent(q)}&benchmark=Public_AR_Current&format=json`, headers: { accept: 'application/json' } });
  if (signal?.aborted || res.status !== 200) return [];
  return censusPlaces(JSON.parse(res.body));
}

async function photon(q: string, signal?: AbortSignal): Promise<Place[]> {
  if (daybookMode().enabled && !daybookMode().offline) return viaServer(q, 'photon', signal);
  if (!isNative) return [];
  const res = await fetch(`${PHOTON}?q=${encodeURIComponent(q)}&limit=6&lang=en`, { credentials: 'omit', signal });
  if (!res.ok) return [];
  return photonPlaces(await res.json());
}

/**
 * Searches both sources at once and reports what there is as each answers
 * (`onResults`, exact addresses first); resolves when both are done. Any
 * failure counts as no results.
 */
export async function searchPlaces(query: string, signal?: AbortSignal, onResults?: (found: PlaceSuggestion[]) => void): Promise<PlaceSuggestion[]> {
  const q = query.trim();
  if (q.length < 3 || (typeof navigator !== 'undefined' && navigator.onLine === false)) return [];
  let exact: Place[] = [];
  let other: Place[] = [];
  const merged = () => toSuggestions(withHouseNumber([...exact, ...other], q));
  const report = () => {
    if (!signal?.aborted) onResults?.(merged());
  };
  const safe = (p: Promise<Place[]>) => p.catch(() => [] as Place[]);
  await Promise.all([
    safe(census(q, signal)).then((r) => {
      exact = r;
      report();
    }),
    safe(photon(q, signal)).then((r) => {
      other = r;
      report();
    }),
  ]);
  return merged();
}
