import { useMemo } from 'react';
import { useT } from '@/i18n';
import { useOccurrences } from './useCalendarData';
import { useNow } from './useNow';
import { nextEventLabel, type NextEventLabel } from '@/lib/nextEvent';

/** The next event and the time left to it, refreshed every minute; null when nothing is coming up soon. */
export function useNextEvent(): NextEventLabel | null {
  const t = useT();
  const now = useNow();
  // Today and tomorrow, read again only when the day changes (not every minute).
  const dayKey = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const range = useMemo(() => {
    const day = new Date(dayKey);
    return { start: day, end: new Date(day.getFullYear(), day.getMonth(), day.getDate() + 2) };
  }, [dayKey]);
  const occurrences = useOccurrences(range);
  return useMemo(() => nextEventLabel(occurrences, now, t), [occurrences, now, t]);
}
