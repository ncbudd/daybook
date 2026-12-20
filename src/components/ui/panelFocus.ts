// Daybook: a panel that slides over the page on a phone (the drawer, the
// tasks panel) behaves like a dialog for the keyboard: it takes the focus when
// it opens, Tab and Shift+Tab stay inside it, Escape closes it, and the focus
// goes back to where it was. Matters with a hardware keyboard (Minimal Phone 2).
import { useEffect, useRef, type RefObject } from 'react';
import { isModalOpen } from './Modal';

const TABBABLE = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';

function stops(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => !el.matches(':disabled') && !el.closest('[inert]') && el.getClientRects().length > 0);
}

/** Open panels, bottom to top: Escape closes only the top one. */
const openPanels: HTMLElement[] = [];
/** Those of them that keep the calendar's shortcuts from the page behind. */
const blocking = new Set<HTMLElement>();

/** Whether a sliding panel is open that the calendar's shortcuts wait for. */
export function isPanelOpen(): boolean {
  return blocking.size > 0;
}

/** Whether the focus is in something drawn over the panel (a dialog or a menu opened from it). */
function inLayerAbove(panel: HTMLElement, el: HTMLElement | null): boolean {
  return !!el && !panel.contains(el) && !!el.closest('[role="dialog"], [role="menu"], [data-floating-ui-portal]');
}

/**
 * `active`: while the panel is shown (for a component that stays mounted).
 * `blockShortcuts`: false for an event's sheet, where E and Delete act on the event.
 */
export function usePanelFocus(ref: RefObject<HTMLElement | null>, onClose: () => void, { active = true, blockShortcuts = true }: { active?: boolean; blockShortcuts?: boolean } = {}) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!active) return;
    // A panel in a portal (FloatingPortal) is there a frame or two later.
    let stop: (() => void) | undefined;
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      if (ref.current) stop = start(ref.current);
      else if (tries++ < 10) frame = requestAnimationFrame(attempt);
    };
    attempt();
    return () => {
      cancelAnimationFrame(frame);
      stop?.();
    };
  }, [ref, active, blockShortcuts]);

  function start(panel: HTMLElement): () => void {
    const opener = document.activeElement as HTMLElement | null;
    openPanels.push(panel);
    if (blockShortcuts) blocking.add(panel);
    if (!panel.hasAttribute('tabindex')) panel.tabIndex = -1;
    // The panel itself first: Tab then goes to its first control, unless a child (autoFocus) already took it.
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (openPanels[openPanels.length - 1] !== panel || e.defaultPrevented || isModalOpen()) return;
      const active = document.activeElement as HTMLElement | null;
      if (inLayerAbove(panel, active)) return;
      if (e.key === 'Escape') {
        if ((e.target as HTMLElement | null)?.closest?.('[aria-expanded="true"]')) return;
        e.preventDefault();
        e.stopPropagation();
        close.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const list = stops(panel);
      if (!list.length) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      if (!active || !panel.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault();
        last.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      const at = openPanels.lastIndexOf(panel);
      if (at >= 0) openPanels.splice(at, 1);
      blocking.delete(panel);
      const now = document.activeElement;
      if ((!now || now === document.body || panel.contains(now) || !now.isConnected) && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }
}
