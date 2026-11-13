// Whether the command palette is open, for the shortcuts to wait for it. Apart from the palette itself so that
// the shortcuts do not depend on a component.
let openCount = 0;

/** The palette opened (true) or closed (false); a counter survives a strict-mode remount. */
export function setPaletteOpen(open: boolean): void {
  openCount = Math.max(0, openCount + (open ? 1 : -1));
}

/** Whether the palette is open: the calendar's shortcuts wait for it (useShortcuts). */
export function isPaletteOpen(): boolean {
  return openCount > 0;
}
