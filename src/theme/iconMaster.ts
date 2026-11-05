// The app icon's master drawing, on the 108 × 108 grid of an Android adaptive
// icon. Daybook: a dated page, a tear-off calendar leaf with two binding tabs,
// an ember header, a folded bottom-right corner and a large 4 (the day the
// plan for Daybook was made, 4 November 2026). Every icon is made from it: the
// web tile and favicon (theme/logo.ts), the installed-app and Android rasters
// (scripts/render-icons.mjs), the adaptive, monochrome and notification
// drawables in android/app/src/main/res. Paths drawn by scripts/icon-page.mjs.
//
// Two palettes: Paper (an ink page and an ember header on the paper of the
// Hearth frame), which is the icon everywhere, and Ink (a paper page and an
// amber header on the brand ink), which only the logo in the app uses, in the
// dark themes.
//
// Two drawings: the page with an outline of 3.5, and for 48 px and less (the
// favicon, the small logo, the notification icon) the same page with an
// outline of 5 and a bolder 4. Both span x 33..75 and y 27..81, centred on
// (54, 54) and inside the safe circle of radius 33. The holes (the page's
// inside, the 4's counter) wind against their outlines, so they stay open
// under the default nonzero fill rule of SVG and Android vectors alike.
//
// The constant names are upstream's (ICON_DAYS_PATH: what is drawn in the ink;
// ICON_TODAY_PATH: what is drawn in the accent), so the scripts that read them
// stay as they are.
//
// Plain string constants and nothing else, so a Node script can read them
// too: `node --experimental-strip-types`, or by the pattern
// /export const (\w+) = '([^']*)';/g.

/** The brand ink: the page on Paper, the ground of Ink, the notification accent. */
export const ICON_BRAND = '#2A231E';

/** The paper: the ground of the icon (the Hearth frame), the page on Ink. */
export const ICON_PAPER = '#EFE6D6';

/** The header on Paper (Hearth's ember). */
export const ICON_TODAY = '#C0451D';

/** The header on Ink (Lamplight's amber). */
export const ICON_TODAY_INK = '#E5AB4F';

/** In the ink: the page's outline, its binding tabs and the 4, on the 108 grid. */
export const ICON_DAYS_PATH = 'M39 31H69a6 6 0 0 1 6 6V69L63 81H39a6 6 0 0 1 -6 -6V37a6 6 0 0 1 6 -6ZM69 34.5H39a2.5 2.5 0 0 0 -2.5 2.5V75a2.5 2.5 0 0 0 2.5 2.5H61.55L71.5 67.55V37a2.5 2.5 0 0 0 -2.5 -2.5ZM43 29a2 2 0 0 1 2 -2a2 2 0 0 1 2 2V34.5H43ZM61 29a2 2 0 0 1 2 -2a2 2 0 0 1 2 2V34.5H61ZM54.45 51H59.05V65.88H63V70.25H59.05V75H54.45V70.25H44V65.88ZM54.45 59L49.62 65.88H54.45Z';

/** In the accent: the page's header. */
export const ICON_TODAY_PATH = 'M36.5 46V37a2.5 2.5 0 0 1 2.5 -2.5H69a2.5 2.5 0 0 1 2.5 2.5V46Z';

/** The small drawing in the ink: the same page, bolder. */
export const ICON_SMALL_DAYS_PATH = 'M39 31H69a6 6 0 0 1 6 6V69L63 81H39a6 6 0 0 1 -6 -6V37a6 6 0 0 1 6 -6ZM69 36H39a1 1 0 0 0 -1 1V75a1 1 0 0 0 1 1H60.93L70 66.93V37a1 1 0 0 0 -1 -1ZM43 29.75a2.75 2.75 0 0 1 2.75 -2.75a2.75 2.75 0 0 1 2.75 2.75V36H43ZM59.5 29.75a2.75 2.75 0 0 1 2.75 -2.75a2.75 2.75 0 0 1 2.75 2.75V36H59.5ZM54.55 50.5H61.05V66H64V72.18H61.05V75.5H54.55V72.18H43V66ZM54.55 61.38L51.11 66H54.55Z';

/** The small drawing's header. */
export const ICON_SMALL_TODAY_PATH = 'M38 46V37a1 1 0 0 1 1 -1H69a1 1 0 0 1 1 1V46Z';
