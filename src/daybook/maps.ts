// Daybook: where a tapped address opens. In the Android app, the phone's own
// maps app (a geo: link, which Android hands to the default maps app: Google
// Maps, Organic Maps, Waze...). In a browser, the map site chosen in Settings
// → General (Google Maps by default: it finds house numbers OpenStreetMap
// often lacks).

export type MapsProvider = 'google' | 'apple' | 'osm';

export const MAPS_PROVIDERS: { value: MapsProvider; label: string }[] = [
  { value: 'google', label: 'Google Maps' },
  { value: 'apple', label: 'Apple Maps' },
  { value: 'osm', label: 'OpenStreetMap' },
];

/** The link for `address`: geo: in the app, the chosen map site in a browser. */
export function mapLink(address: string, native: boolean, provider: MapsProvider = 'google'): string {
  const q = encodeURIComponent(address.trim());
  if (native) return `geo:0,0?q=${q}`;
  if (provider === 'apple') return `https://maps.apple.com/?q=${q}`;
  if (provider === 'osm') return `https://www.openstreetmap.org/search?query=${q}`;
  return `https://www.google.com/maps/search/?api=1&query=${q}`;
}
