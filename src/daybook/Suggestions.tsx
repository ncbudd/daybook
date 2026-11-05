// Daybook: the list of suggestions under a field (Where, participants).
// Keyboard: ↓/↑ move, Enter picks, Escape closes. Pointer: a tap picks
// without the field losing the focus (the soft keyboard stays up).
import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react';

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

export function SuggestionList({ items, open, onPick, footer, listId, active, setActive }: Props & { listId: string; active: number; setActive: (i: number) => void }) {
  if (!open || (!items.length && !footer)) return null;
  return (
    <div className="bg-bg-elevated border-border absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-xl border shadow-[var(--shadow)]">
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
