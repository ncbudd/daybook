// Daybook: pull the calendar down to refresh (touch screens). A pull that
// starts where nothing above can scroll further (the top of the agenda or of
// the hours, or a month, which does not scroll) shows a round arrow that
// follows the finger; let go past the mark and every account syncs in full,
// sending queued offline changes first. Sideways swipes (the pager) and
// pulls that begin in a scrolled list are left alone.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { RefreshCw } from 'lucide-react';
import { useData } from '@/store/data';
import { useUi } from '@/store/ui';
import { loadContacts } from './contacts';

/** How far (px, after resistance) the arrow must come down for a refresh. */
export const PULL_TRIGGER = 64;
const PULL_MAX = 96;
/** The finger moves this much for each pixel the arrow does. */
const RESISTANCE = 2.2;

/** Whether any element from `target` up to `root` is scrolled away from its top. */
export function scrolledAbove(target: Element | null, root: Element): boolean {
  for (let el: Element | null = target; el && el !== root.parentElement; el = el.parentElement) {
    if (el instanceof HTMLElement && el.scrollTop > 0) return true;
  }
  return false;
}

/** The arrow's distance for a finger pulled `dy` px down. */
export function pullDistance(dy: number): number {
  return Math.max(0, Math.min(PULL_MAX, dy / RESISTANCE));
}

export async function refreshEverything(): Promise<void> {
  const { accounts, syncAccount } = useData.getState();
  // The contacts too: people and places suggested while typing.
  void loadContacts(true);
  const results = await Promise.allSettled(accounts.map((a) => syncAccount(a.id, { full: true })));
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed) useUi.getState().toast(failed === results.length ? 'Could not refresh. Changes are kept and sent later.' : 'Some calendars could not be refreshed.', 'error');
}

export function PullToRefresh({ root }: { root: RefObject<HTMLElement | null> }) {
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const gesture = useRef<{ x: number; y: number; active: boolean; decided: boolean } | null>(null);
  const pullRef = useRef(0);
  const busyRef = useRef(false);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    /** No pull after all: the arrow goes, and nothing is refreshed. */
    const drop = () => {
      gesture.current = null;
      if (!pullRef.current) return;
      pullRef.current = 0;
      setPull(0);
    };
    const start = (e: TouchEvent) => {
      if (busyRef.current) return;
      // A second finger: a pinch.
      if (e.touches.length !== 1) return drop();
      // Not from inside a dialog or menu laid over the calendar, nor from a scrolled list.
      const target = e.target as Element;
      if (target.closest('[role="dialog"],[role="menu"]') || scrolledAbove(target, el)) return;
      gesture.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, active: false, decided: false };
    };
    const move = (e: TouchEvent) => {
      const g = gesture.current;
      if (!g) return;
      // Something under the finger took the move (an event picked up in the time grid): not a pull.
      if (e.defaultPrevented) return drop();
      const dx = e.touches[0].clientX - g.x;
      const dy = e.touches[0].clientY - g.y;
      if (!g.decided) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        g.decided = true;
        // Only a clearly downward pull; anything sideways or upward is someone else's.
        g.active = dy > 0 && dy > Math.abs(dx) * 1.5;
        if (!g.active) {
          gesture.current = null;
          return;
        }
      }
      pullRef.current = pullDistance(dy);
      setPull(pullRef.current);
    };
    const end = () => {
      const g = gesture.current;
      gesture.current = null;
      if (!g?.active) return;
      const fire = pullRef.current >= PULL_TRIGGER;
      pullRef.current = 0;
      if (!fire) return setPull(0);
      busyRef.current = true;
      setBusy(true);
      setPull(PULL_TRIGGER * 0.75);
      void refreshEverything().finally(() => {
        busyRef.current = false;
        setBusy(false);
        setPull(0);
      });
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', end);
    // The system took the touch (its own gesture, a call): nobody let go.
    el.addEventListener('touchcancel', drop);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', drop);
    };
  }, [root]);

  if (!pull && !busy) return null;
  const ready = pull >= PULL_TRIGGER;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex justify-center" style={{ transform: `translateY(${pull - 40}px)`, transition: gesture.current ? 'none' : 'transform 180ms ease-out' }}>
      <div
        role="status"
        aria-label={busy ? 'Refreshing' : ready ? 'Let go to refresh' : 'Pull to refresh'}
        className={`bg-bg-elevated border-border-weak shadow-elevated flex h-10 w-10 items-center justify-center rounded-full border ${ready || busy ? 'text-primary' : 'text-text-weak'}`}
      >
        <RefreshCw size={18} className={busy ? 'animate-spin' : ''} style={busy ? undefined : { transform: `rotate(${(pull / PULL_TRIGGER) * 270}deg)` }} />
      </div>
    </div>
  );
}
