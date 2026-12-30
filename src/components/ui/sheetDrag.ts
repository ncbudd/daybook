import { useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { EASE_OUT, animatePeriod, prefersReducedMotion } from '@/hooks/usePeriodTransition';
import { VelocityTracker } from '@/hooks/useSwipePager';

/** A sheet pulled down this far, or flicked down this fast (px/ms), closes. */
export const SHEET_CLOSE_PX = 96;
export const SHEET_CLOSE_SPEED = 0.5;

/** Whether a sheet let go after being pulled down `dy` px at `vy` px/ms closes. */
export function sheetCloses(dy: number, vy: number): boolean {
  return dy > SHEET_CLOSE_PX || vy > SHEET_CLOSE_SPEED;
}

/**
 * Pulling the sheet down by its handle: the sheet follows the pointer (not
 * above where it rests), and closes when let go far enough down or with a
 * flick; otherwise it springs back.
 */
export function useSheetDrag(sheet: RefObject<HTMLDivElement | null>, close: () => void) {
  const start = useRef<{ id: number; y: number; tracker: VelocityTracker } | null>(null);
  const offset = (e: ReactPointerEvent) => Math.max(0, e.clientY - (start.current?.y ?? e.clientY));
  return {
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      start.current = { id: e.pointerId, y: e.clientY, tracker: new VelocityTracker() };
      start.current.tracker.add(e.clientY, e.timeStamp);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (start.current?.id !== e.pointerId || !sheet.current) return;
      start.current.tracker.add(e.clientY, e.timeStamp);
      if (!prefersReducedMotion()) sheet.current.style.transform = `translateY(${offset(e)}px)`;
    },
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => {
      const s = start.current;
      if (s?.id !== e.pointerId) return;
      const dy = offset(e);
      start.current = null;
      const el = sheet.current;
      if (sheetCloses(dy, s.tracker.velocity())) {
        if (el && !prefersReducedMotion()) {
          const out = animatePeriod(el, [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(100%)' }], { duration: 160, easing: 'ease-in', fill: 'forwards' });
          if (out) return void out.finished.then(close, close);
        }
        return close();
      }
      if (!el) return;
      el.style.transform = '';
      if (dy && !prefersReducedMotion()) animatePeriod(el, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 180, easing: EASE_OUT });
    },
    onPointerCancel: () => {
      start.current = null;
      if (sheet.current) sheet.current.style.transform = '';
    },
  };
}
