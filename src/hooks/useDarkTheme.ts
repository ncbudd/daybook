import { themeById } from '@/theme/themes';
import { useThemeId } from '@/hooks/useThemeId';

/** Whether the theme in use is a dark one, as the root applies it (fixed, the system's choice, or the schedule). */
export function useDarkTheme(): boolean {
  return themeById(useThemeId()).dark;
}
