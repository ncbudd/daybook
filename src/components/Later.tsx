import { useEffect, useState, type ComponentType } from 'react';
import { t } from '@/i18n';
import { useUi } from '@/store/ui';

/** How long after a failed load the next try is made; after the last one a notice offers a reload. */
const RETRY_MS = [1000, 4000];

type Load = () => Promise<ComponentType>;

const loadScreens: Load = () => import('@/LaterScreens').then((m) => m.LaterScreens);

/**
 * Loads the screens that open over the calendar as soon as the calendar
 * itself is drawn. The service worker keeps the file (index.html names it),
 * so this fails only without a network on the very first visit, or when a new
 * release replaced the files while this page was loading.
 */
export function Later({ load = loadScreens }: { load?: Load }) {
  const [Screens, setScreens] = useState<ComponentType | null>(null);
  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async (tries: number) => {
      try {
        const loaded = await load();
        if (!gone) setScreens(() => loaded);
      } catch (err) {
        if (gone) return;
        console.error('A part of the app could not load', err instanceof Error ? err.name : 'unknown');
        if (tries < RETRY_MS.length) timer = setTimeout(() => void attempt(tries + 1), RETRY_MS[tries]);
        else useUi.getState().toast(t('app.laterFailed'), 'error', { label: t('app.failure.reload'), run: () => location.reload() }, 'later-screens');
      }
    };
    void attempt(0);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [load]);
  return Screens && <Screens />;
}
