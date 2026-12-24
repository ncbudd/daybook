// Floating panels (menus, pickers, the event's card, quick create) are placed
// by floating-ui after they mount. Two things put them at the top-left corner
// of the page first:
// - until the first placement their style is left 0, top 0, so they stay
//   unseen until then. Unseen, not hidden: a panel's field can take the focus
//   and its size can be measured meanwhile;
// - floating-ui places by `transform: translate(…)` by default, which the
//   pop-in animation's own `transform` overrides while it runs: the panel
//   popped in at the corner and jumped into place when the animation ended.
//   Every panel is therefore placed by left/top (`transform: false`).
import type { CSSProperties } from 'react';
import type { Middleware } from '@floating-ui/react';

/** `value` kept within `padding` of both ends of a span of `boundary`, for a box of `size` (the start wins when it cannot fit). */
export function clampInto(value: number, size: number, boundary: number, padding: number): number {
  return Math.max(padding, Math.min(value, boundary - size - padding));
}

/**
 * Last middleware of a popover placed beside something: `shift` only moves
 * a panel along the side it sits on, so a panel flipped to the left of a
 * target near the middle of a wide phone could still start off the page
 * (or above it). This keeps the whole panel inside the viewport.
 */
export function keepInViewport(padding = 8): Middleware {
  return {
    name: 'keepInViewport',
    fn: ({ x, y, rects }) => {
      // The Android app draws behind the status bar and the gesture bar, where nothing can be tapped.
      const root = getComputedStyle(document.documentElement);
      const [top, bottom] = ['--safe-top', '--safe-bottom'].map((name) => parseFloat(root.getPropertyValue(name)) || 0);
      return {
        x: clampInto(x, rects.floating.width, document.documentElement.clientWidth, padding),
        y: top + clampInto(y - top, rects.floating.height, window.innerHeight - top - bottom, padding),
      };
    },
  };
}

/** A menu or picker taller than the screen (a phone with a keyboard under a square one, a phone on its side) scrolls. */
export const FITS_SCREEN = 'max-h-[calc(100dvh-16px-var(--safe-top)-var(--safe-bottom))] overflow-y-auto overscroll-contain';

/** The panel's style: its placement once there is one, and unseen before. */
export function placedStyle(styles: CSSProperties, isPositioned: boolean): CSSProperties {
  return isPositioned ? styles : { ...styles, opacity: 0 };
}

/** The pop-in animation, started once the panel is where it belongs. */
export function popIn(isPositioned: boolean): string {
  return isPositioned ? 'animate-pop' : '';
}
