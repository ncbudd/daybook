// Ids that themes and fonts had in earlier versions. Settings saved by an
// earlier version still hold them, so they have to keep resolving: a retired
// theme is only a name here, and the settings migration maps it to the offered
// theme of the same lightness (`pickableThemeId`).

/** Settings version 3 (app 1.0) renamed the themes: the ids before that, with their 1.0 id. */
const RENAMED_THEME_IDS: ReadonlyMap<string, string> = new Map([
  ['snow', 'daylight'],
  ['carbon', 'graphite'],
  ['classic', 'ink'],
  ['legacy', 'harbor'],
  ['monokai', 'retro'],
  ['contrast', 'high-contrast'],
]);

/**
 * Settings version 4 (app 1.1) kept five themes of the app's own. Each 1.0
 * theme that went resolves to the nearest one of the same lightness, so a
 * light choice stays light and a dark one dark.
 */
const RETIRED_THEME_IDS: ReadonlyMap<string, string> = new Map<string, string>([
  ['ink', 'daylight'],
  ['harbor', 'daylight'],
  ['dusk', 'daylight'],
  ['azure', 'daylight'],
  ['paper', 'linen'],
  ['retro', 'graphite'],
  ['pine', 'graphite'],
  ['midnight', 'graphite'],
]);

/** The 1.0 id of a theme, given its id from any version before. Other values pass through. */
export function renamedThemeId(id: string): string {
  return RENAMED_THEME_IDS.get(id) ?? id;
}

/** Today's id of a theme, given its id from any version. Other values pass through. */
export function currentThemeId(id: string): string {
  const renamed = renamedThemeId(id);
  return RETIRED_THEME_IDS.get(renamed) ?? renamed;
}

/** The retired themes that were dark; every other retired theme was light. */
const RETIRED_DARK = new Set(['graphite', 'night', 'high-contrast']);

/** Whether a retired theme (by any id it ever had) was dark. */
export function retiredThemeIsDark(id: string): boolean {
  return RETIRED_DARK.has(currentThemeId(id));
}

/** Every theme id of an earlier version, with the retired theme it resolves to (see `pickableThemeId` for what that becomes). */
export const LEGACY_THEME_IDS: ReadonlyMap<string, string> = new Map(
  [...RENAMED_THEME_IDS.keys(), ...RETIRED_THEME_IDS.keys()].map((id) => [id, currentThemeId(id)]),
);

/** Fonts that are no longer bundled map to the closest family that is. */
export const LEGACY_FONT_IDS: ReadonlyMap<string, string> = new Map([
  ['lexend', 'outfit'],
  ['ibm-plex-sans', 'inter'],
  ['source-sans-3', 'open-sans'],
]);

/** Today's id of a font, given its id from any version. Other values pass through. */
export function currentFontId(id: string): string {
  return LEGACY_FONT_IDS.get(id) ?? id;
}
