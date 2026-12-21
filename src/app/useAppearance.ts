import { useEffect } from 'react';
import { App as CapApp } from '@capacitor/app';
import { SystemBars, SystemBarsStyle } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { applyTheme, themeById } from '@/theme/themes';
import { applyFont, fontById } from '@/theme/fonts';
import { useThemeId } from '@/hooks/useThemeId';
import { refreshSystemFontScale, useTextScale } from '@/hooks/useTextScale';
import { isNative } from '@/lib/platform';
import { tellBackground } from '@/lib/display';

/** Applies theme, font, shape, density and text size to the document. */
export function useAppearance() {
  const accentColor = useSettings((s) => s.accentColor);
  const density = useSettings((s) => s.density);
  const shape = useSettings((s) => s.shape);
  const fontFamily = useSettings((s) => s.fontFamily);
  const serifHeadings = useSettings((s) => s.serifHeadings);
  const id = useThemeId();
  const scale = useTextScale();
  useEffect(() => {
    const def = themeById(id);
    applyTheme(def, accentColor);
    if (isNative) {
      // The system bars take the frame's colour: light icons on a dark theme, dark ones on a light theme
      // (every light theme has a light frame). Until the page gets here, the window's theme keeps them
      // light (android/app/src/main/res/values/styles.xml).
      // Both have to know: SystemBars sets the icons again whenever the phone's own dark mode or the
      // rotation changes, by the phone's mode if nobody told it (dark icons on a dark theme then).
      // Before `tellBackground`: it also paints the window in the theme's light colour.
      void SystemBars.setStyle({ style: def.dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {});
      void StatusBar.setStyle({ style: def.dark ? Style.Dark : Style.Light }).catch(() => {});
      void StatusBar.setBackgroundColor({ color: def.tokens.frameBg }).catch(() => {});
      // And the app paints the frame colour behind the page, so that no light window shows below it
      // while the keyboard slides in (src/lib/display.ts).
      tellBackground(def.tokens.frameBg);
    }
  }, [id, accentColor]);
  useEffect(() => applyFont(fontById(fontFamily)), [fontFamily]);
  // Daybook: a book serif for dates and headings, loaded only when it is on.
  useEffect(() => {
    const root = document.documentElement;
    if (!serifHeadings) {
      delete root.dataset.serif;
      return;
    }
    root.dataset.serif = '';
    void import('@fontsource-variable/source-serif-4/index.css').catch(() => {});
  }, [serifHeadings]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.density = density;
    root.dataset.shape = shape;
    root.style.setProperty('--font-scale', String(scale));
    root.lang = 'en';
  }, [density, shape, scale]);
  // The system's font size: read at start, and again when the app comes back
  // to the front, since it may have been changed in the system's settings.
  useEffect(() => {
    void refreshSystemFontScale();
    if (!isNative) return;
    const resume = CapApp.addListener('resume', () => void refreshSystemFontScale());
    return () => void resume.then((h) => h.remove());
  }, []);
  // Holiday calendars are generated again when the year has changed.
  useEffect(() => useData.getState().refreshHolidayCalendars(), []);
}
