import { useEffect, useState } from 'react';

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** Phones and narrow windows: drawer sidebar, bar of views at the bottom, FAB. */
export const useIsMobile = () => useMediaQuery('(max-width: 760px)');
/**
 * Below this width the sidebar is a drawer and the tasks panel a sheet; from it
 * up (an unfolded foldable is 842 css px, a tablet in portrait 800) the sidebar sits beside the page.
 */
export const NARROW_QUERY = '(max-width: 839px)';
/** Tablets in portrait: sidebar becomes a drawer but views stay full. */
export const useIsNarrow = () => useMediaQuery(NARROW_QUERY);
/** The tasks panel has room beside the sidebar and a week only from here; below it opens over the page as a sheet. */
export const useIsCompact = () => useMediaQuery('(max-width: 1100px)');
