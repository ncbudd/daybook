// Daybook: an event's travel time (src/lib/travel.ts) in the time grid: a
// hatched block in the event's colour right above it, as tall as the trip.
// Drawn inside the event's box, so it shares the event's column; it takes no
// clicks (the grid under it stays a place to create an event).
import type { CSSProperties } from 'react';

export function travelBlockStyle(minutes: number, pxPerMin: number, color: string): CSSProperties {
  return {
    height: Math.max(4, minutes * pxPerMin - 2),
    backgroundImage: `repeating-linear-gradient(135deg, color-mix(in srgb, ${color} 42%, transparent) 0 3px, transparent 3px 7px)`,
    borderColor: `color-mix(in srgb, ${color} 70%, transparent)`,
  };
}

export function TravelBlock({ minutes, pxPerMin, color }: { minutes: number; pxPerMin: number; color: string }) {
  return (
    <div
      data-travel
      aria-hidden
      className="pointer-events-none absolute inset-x-0 bottom-full mb-0.5 rounded-t-md border-l-2 border-dashed"
      style={travelBlockStyle(minutes, pxPerMin, color)}
    />
  );
}
