// Daybook: says something to a screen reader without a toast on screen,
// through the toasts' polite live region (Toasts.tsx, data-live="polite"),
// the same way they are said: emptied first, then written a moment later,
// so the same words twice are said twice. Without that region (a test, a
// screen before the app) a hidden region of its own is used.
const GAP_MS = 60;
let own: HTMLElement | null = null;

function region(): HTMLElement {
  const shared = document.querySelector<HTMLElement>('[data-live="polite"]');
  if (shared) return shared;
  if (!own || !own.isConnected) {
    own = document.createElement('div');
    own.className = 'sr-only';
    own.setAttribute('aria-live', 'polite');
    own.setAttribute('aria-atomic', 'true');
    own.dataset.announce = '';
    document.body.appendChild(own);
  }
  return own;
}

let seq = 0;

export function announce(text: string): void {
  if (typeof document === 'undefined') return;
  const el = region();
  // Not a number: the toasts mark the region with their ids.
  const id = `say${++seq}`;
  el.textContent = '';
  el.dataset.next = id;
  setTimeout(() => {
    if (el.dataset.next === id) el.textContent = text;
  }, GAP_MS);
}
