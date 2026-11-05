// Daybook: OpenStreetMap address search for the Where field (Photon).
// In the browser on a Daybook server it goes through the server
// (/api/daybook/places), so the search service sees the server, not the
// browser; the Android app asks Photon itself. Offline, or when the search
// fails, there are no results: the device's own suggestions still show.
import { daybookMode } from '@/daybook/mode';
import type { PlaceSuggestion } from './contacts';

const PHOTON = 'https://photon.komoot.io/api/';

interface Place {
  name: string;
  address: string;
  label: string;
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
    const label = name && name !== street ? `${name}, ${address}` : address || name;
    if (label) out.push({ name: name && name !== street ? name : '', address, label });
  }
  return out;
}

export function toSuggestions(places: Place[]): PlaceSuggestion[] {
  return places.map((p) => ({ value: p.label, title: p.name || p.address, detail: p.name ? p.address : undefined, source: 'search' as const }));
}

/** Searches; resolves to [] on any failure (offline, out of reach, switched off). */
export async function searchPlaces(query: string, signal?: AbortSignal): Promise<PlaceSuggestion[]> {
  const q = query.trim();
  if (q.length < 3 || (typeof navigator !== 'undefined' && navigator.onLine === false)) return [];
  try {
    if (daybookMode().enabled && !daybookMode().offline) {
      const res = await fetch(`/api/daybook/places?q=${encodeURIComponent(q)}`, { credentials: 'same-origin', signal });
      if (!res.ok) return [];
      const body = (await res.json()) as { places?: Place[] };
      return toSuggestions(Array.isArray(body.places) ? body.places : []);
    }
    const res = await fetch(`${PHOTON}?q=${encodeURIComponent(q)}&limit=6&lang=en`, { credentials: 'omit', signal });
    if (!res.ok) return [];
    return toSuggestions(photonPlaces(await res.json()));
  } catch {
    return [];
  }
}
