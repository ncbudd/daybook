// Daybook: the list of suggestions under a field (Where, participants).
// Keyboard: ↓/↑ move, Enter picks, Escape closes. Pointer: a tap picks
// without the field losing the focus (the soft keyboard stays up).
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export interface SuggestionItem {
  key: string;
  title: string;
  detail?: string;
  icon?: ReactNode;
}

interface Props {
  items: SuggestionItem[];
  open: boolean;
  onPick: (key: string) => void;
  onClose: () => void;
  /** Shown under the items, small (where the results come from). */
  footer?: ReactNode;
}

/** The keyboard handling and the ids, for the field the list belongs to. */
export function useSuggestionKeys(items: SuggestionItem[], open: boolean, onPick: (key: string) => void, onClose: () => void) {
  const listId = useId();
  const [active, setActive] = useState(-1);
  useEffect(() => setActive(-1), [items.length, open]);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): boolean => {
    if (!open || !items.length) return false;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1) % items.length);
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i <= 0 ? items.length - 1 : i - 1));
      return true;
    }
    if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      onPick(items[active].key);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return true;
    }
    return false;
  };
  const inputProps = {
    role: 'combobox' as const,
    'aria-expanded': open && items.length > 0,
    'aria-controls': listId,
    'aria-autocomplete': 'list' as const,
    'aria-activedescendant': open && active >= 0 ? `${listId}-${active}` : undefined,
  };
  return { listId, active, setActive, onKeyDown, inputProps };
}

const LIST_MAX = 288; // 18rem, Tailwind's max-h-72
const LIST_MIN = 120; // about two suggestions

/**
 * Where the list fits: under the field, or above it when the field is low in a
 * popover or a bottom sheet (or the soft keyboard is up), at most as tall as
 * the room there. Room ends at the screen (the visual viewport, which leaves
 * out the keyboard) or at a scrolling or clipping box around the field.
 */
export function placeList(field: DOMRect, bounds: { top: number; bottom: number }, wanted: number): { above: boolean; maxHeight: number } {
  const gap = 4 + 8;
  const below = bounds.bottom - field.bottom - gap;
  const above = field.top - bounds.top - gap;
  const fitsBelow = below >= Math.min(wanted, LIST_MIN);
  const useAbove = !fitsBelow && above > below;
  return { above: useAbove, maxHeight: Math.max(80, Math.min(LIST_MAX, useAbove ? above : below)) };
}

function roomAround(el: HTMLElement): { top: number; bottom: number } {
  const vv = window.visualViewport;
  let top = vv ? vv.offsetTop : 0;
  let bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const style = getComputedStyle(p);
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
      const r = p.getBoundingClientRect();
      top = Math.max(top, r.top);
      bottom = Math.min(bottom, r.bottom);
    }
  }
  return { top, bottom };
}

export function SuggestionList({ items, open, onPick, footer, listId, active, setActive }: Props & { listId: string; active: number; setActive: (i: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ above: boolean; maxHeight: number }>({ above: false, maxHeight: LIST_MAX });
  const shown = open && (items.length > 0 || !!footer);
  useLayoutEffect(() => {
    const list = ref.current;
    const field = list?.parentElement;
    if (!shown || !list || !field) return;
    const update = () => setPlace(placeList(field.getBoundingClientRect(), roomAround(field), list.scrollHeight));
    update();
    window.visualViewport?.addEventListener('resize', update);
    window.addEventListener('resize', update);
    return () => {
      window.visualViewport?.removeEventListener('resize', update);
      window.removeEventListener('resize', update);
    };
  }, [shown, items.length]);
  // The highlighted row stays in view as the arrows move it.
  useEffect(() => {
    if (shown) document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [shown, active, listId]);
  if (!shown) return null;
  return (
    <div
      ref={ref}
      style={{ maxHeight: place.maxHeight }}
      className={`bg-bg-elevated border-border absolute inset-x-0 z-30 overflow-y-auto rounded-xl border shadow-[var(--shadow)] ${place.above ? 'bottom-full mb-1' : 'top-full mt-1'}`}
    >
      <ul id={listId} role="listbox" className="py-1">
        {items.map((item, i) => (
          <li
            key={item.key}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            className={`flex cursor-pointer items-start gap-2.5 px-3 py-2 text-[0.8125rem] ${i === active ? 'bg-primary-weak' : 'hover:bg-bg-weak'}`}
            // Keeps the focus in the field, so the soft keyboard stays and blur does not close the list first.
            onPointerDown={(e) => e.preventDefault()}
            onPointerEnter={() => setActive(i)}
            onClick={() => onPick(item.key)}
          >
            {item.icon && <span className="text-text-weak mt-0.5 shrink-0">{item.icon}</span>}
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{item.title}</span>
              {item.detail && <span className="text-text-weak block truncate">{item.detail}</span>}
            </span>
          </li>
        ))}
      </ul>
      {footer && <div className="text-text-hint border-border-weak border-t px-3 py-1.5 text-[0.6875rem]">{footer}</div>}
    </div>
  );
}
