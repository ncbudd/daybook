// Daybook: where a keyboard move (src/daybook/keyMove.ts) puts a timed event
// in the time grid, drawn in its day's column while the keys are pressed.
import type { ReactNode } from 'react';
import { isSameDay, wallMinutes } from '@/lib/date';
import { useKeyMovePreview, type KeyMovePreview as Preview } from '@/daybook/keyMove';

export function KeyMovePreview({ day, pxPerMin, children }: { day: Date; pxPerMin: number; children: (preview: Preview, heightPx: number) => ReactNode }) {
  const preview = useKeyMovePreview((s) => s.preview);
  if (!preview || preview.allDay || !isSameDay(preview.start, day)) return null;
  const top = wallMinutes(preview.start, day);
  const bottom = Math.min(1440, wallMinutes(preview.end, day));
  const heightPx = Math.max(18, (bottom - top) * pxPerMin - 2);
  return (
    <div data-keymove-preview className="pointer-events-none absolute right-1.5 left-px z-[3]" style={{ top: top * pxPerMin + 1, height: heightPx }}>
      {children(preview, heightPx)}
    </div>
  );
}
