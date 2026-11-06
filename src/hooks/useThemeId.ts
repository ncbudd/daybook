// The theme in use, as the settings choose it: one fixed theme, or the light or
// dark one of a pair by the system's choice or (Daybook) by the clock.
import { useEffect, useState } from 'react';
import { useSettings } from '@/store/settings';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { msUntilNextSwitch, wantsDark } from '@/theme/schedule';

/** True while the settings' schedule says dark; re-read at each switch and when the app comes back to the front. */
function useScheduleTick(on: boolean, lightFrom: number, darkFrom: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!on) return;
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => {
          setTick((n) => n + 1);
          arm();
        },
        msUntilNextSwitch(new Date(), lightFrom, darkFrom),
      );
    };
    arm();
    // A phone asleep at the switch: timers wait, so the time is read again on waking.
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        setTick((n) => n + 1);
        arm();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [on, lightFrom, darkFrom]);
  return tick;
}

/** The id of the theme in use now. */
export function useThemeId(): string {
  const themeMode = useSettings((s) => s.themeMode);
  const theme = useSettings((s) => s.theme);
  const lightTheme = useSettings((s) => s.lightTheme);
  const darkTheme = useSettings((s) => s.darkTheme);
  const lightFrom = useSettings((s) => s.lightFrom);
  const darkFrom = useSettings((s) => s.darkFrom);
  const prefersDark = useMediaQuery('(prefers-color-scheme: dark)');
  useScheduleTick(themeMode === 'schedule', lightFrom, darkFrom);
  const dark = wantsDark({ themeMode, lightFrom, darkFrom }, () => prefersDark);
  return dark === null ? theme : dark ? darkTheme : lightTheme;
}
