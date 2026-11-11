import { useEffect, useState } from 'react';

/**
 * The height of what the person can see: the window less an on-screen
 * keyboard that covers it instead of resizing it. Where the keyboard
 * already resizes the window, or when the page is pinch-zoomed, it is the
 * window's own height.
 */
export function visibleHeight(): number {
  const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
  if (!vv || Math.abs(vv.scale - 1) > 0.01) return window.innerHeight;
  return Math.min(window.innerHeight, Math.round(vv.height));
}

export function useVisibleHeight(): number {
  const [height, setHeight] = useState(visibleHeight);
  useEffect(() => {
    const update = () => setHeight(visibleHeight());
    update();
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, []);
  return height;
}
