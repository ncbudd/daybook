import type React from 'react';
import { useUi } from '@/store/ui';
import { useT, type MessageKey } from '@/i18n';
import { Modal } from '@/components/ui/Modal';

const GROUPS: { title: MessageKey; items: { keys: string[]; label: MessageKey }[] }[] = [
  {
    title: 'shortcuts.navigation',
    items: [
      { keys: ['T'], label: 'shortcuts.today' },
      { keys: ['Shift', 'G'], label: 'shortcuts.goToDate' },
      { keys: ['←', '→', 'J', 'K'], label: 'shortcuts.prevNext' },
      { keys: ['D', 'W', 'M', 'Y', 'A'], label: 'shortcuts.views' },
      { keys: ['X'], label: 'shortcuts.customView' },
      { keys: ['1', '–', '6'], label: 'shortcuts.viewNumbers' },
    ],
  },
  {
    title: 'shortcuts.actions',
    items: [
      { keys: ['N', 'C'], label: 'shortcuts.newEvent' },
      { keys: ['Q'], label: 'shortcuts.quickAdd' },
      { keys: ['Shift', 'N'], label: 'shortcuts.newTask' },
      { keys: ['E'], label: 'shortcuts.editEvent' },
      { keys: ['Del'], label: 'shortcuts.deleteEvent' },
      // Daybook: on a focused event in the calendar (src/daybook/keyMove.ts).
      { keys: ['Alt', '↑↓←→'], label: 'shortcuts.moveEvent' },
      { keys: ['Shift', 'Alt', '↑↓'], label: 'shortcuts.resizeEvent' },
      { keys: ['/'], label: 'shortcuts.search' },
      { keys: ['Ctrl', 'K'], label: 'shortcuts.palette' },
      { keys: ['Ctrl', 'Z'], label: 'shortcuts.undo' },
      { keys: ['G'], label: 'shortcuts.tasks' },
      // Everything is kept up to date by itself; R asks for it at once.
      { keys: ['R'], label: 'shortcuts.refresh' },
      { keys: ['S'], label: 'shortcuts.settings' },
      { keys: ['Ctrl', 'Enter'], label: 'shortcuts.save' },
      { keys: ['Esc'], label: 'shortcuts.close' },
      { keys: ['?'], label: 'shortcuts.help' },
    ],
  },
];

export function ShortcutList() {
  const t = useT();
  return (
    <div className="grid gap-6 py-2 sm:grid-cols-2">
      {GROUPS.map((g) => (
        <section key={g.title}>
          <h3 className="text-text-weak mb-2 text-xs font-semibold tracking-wide uppercase">{t(g.title)}</h3>
          <ul className="flex flex-col gap-2">
            {g.items.map((item, i) => (
              <li key={i} className="flex items-center justify-between gap-4">
                <span>{t(item.label)}</span>
                <span className="flex shrink-0 gap-1">
                  {item.keys.map((k) => (
                    <kbd key={k} className="bg-bg-weak border-border-weak min-w-6 rounded-md border px-1.5 py-0.5 text-center font-mono text-xs">
                      {k}
                    </kbd>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Scrolls the dialog's body (the nearest scrolling parent) with the arrow and page keys. */
function scrollByKey(e: React.KeyboardEvent<HTMLElement>) {
  let box: HTMLElement | null = e.currentTarget.parentElement;
  while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
  if (!box) return;
  const page = box.clientHeight * 0.9;
  const by: Record<string, number> = { ArrowDown: 40, ArrowUp: -40, PageDown: page, PageUp: -page, ' ': e.shiftKey ? -page : page };
  if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    box.scrollTop = e.key === 'Home' ? 0 : box.scrollHeight;
    return;
  }
  if (by[e.key] === undefined) return;
  e.preventDefault();
  box.scrollBy({ top: by[e.key] });
}

export function ShortcutsDialog() {
  const open = useUi((s) => s.shortcutsOpen);
  const setOpen = useUi((s) => s.setShortcutsOpen);
  const t = useT();
  return (
    <Modal open={open} onClose={() => setOpen(false)} title={t('shortcuts.title')} size="lg">
      {/* Daybook: focusable, so the arrow keys and Page Down scroll the list on a small screen with a keyboard. */}
      <div tabIndex={0} onKeyDown={scrollByKey} className="focus-visible:outline-primary rounded-md focus-visible:outline-2">
        <ShortcutList />
      </div>
    </Modal>
  );
}
