// Daybook: a phone with a keyboard under a small, near-square screen (Minimal
// Phone 2: 4 inches, about 360 by 413 css px). The ordinary phone layout leaves
// a calendar of 230 px there, so on such a phone the bar of views, the round
// + button and the tall header make room for it, and the keys take their part
// (docs/mockups/minimal-phone-2.html). Every other screen stays as it is.
//
// Asked of the screen, not of the window: an on-screen keyboard makes any
// phone's window this short. While it holds the document carries `data-kp`,
// which the `kp:` variant of the styles reads.
import { useLayoutEffect } from 'react';
import { useKeyboardUi } from './useKeyboardUi';
import { useMediaQuery } from './useMediaQuery';

export const SQUARE_SCREEN_QUERY = '(max-device-width: 480px) and (max-device-height: 480px)';

export function useKeyboardPhone(): boolean {
  const square = useMediaQuery(SQUARE_SCREEN_QUERY);
  const keys = useKeyboardUi();
  return square && keys;
}

/** The same, outside components. */
export function keyboardPhone(): boolean {
  return typeof document !== 'undefined' && document.documentElement.hasAttribute('data-kp');
}

/** Marks the document; called once, at the root of the app. */
export function useKeyboardPhoneMark(): void {
  const on = useKeyboardPhone();
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-kp', on);
  }, [on]);
}
