// Daybook: the command palette (ENH-12), opened with Ctrl/Cmd+K. One box for
// going to a date, switching the view, hiding or showing a calendar, creating
// things, opening a settings section and searching. It is for a keyboard: the
// shortcut and the menu line that show it are not offered on a touch screen.
// A combobox with a listbox (arrows move, Enter runs), Tab stays inside, Esc
// closes and the focus goes back to where it was.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Command as CommandIcon, Printer, X } from 'lucide-react';
import { useT } from '@/i18n';
import { useFormat } from '@/hooks/useFormat';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';
import { useData } from '@/store/data';
import { calendarColor } from '@/lib/color';
import { BACK_DEPTH, useBackButtonLayer } from '@/components/onboarding/back';
import { setPaletteOpen } from './paletteState';
import { buildCommands, paletteItems, type Command } from '@/lib/commands';

export const COMMAND_PALETTE_EVENT = 'daybook:command-palette';

export function openCommandPalette(): void {
  window.dispatchEvent(new Event(COMMAND_PALETTE_EVENT));
}

/**
 * Makes the page behind the palette inert (pointer, keyboard, assistive
 * technology): `aria-modal` alone is not enforced. Only what was not inert
 * already, and not painted above the dialogs (toasts), and only until the
 * palette goes.
 */
function inertBehind(palette: HTMLElement): () => void {
  const made: HTMLElement[] = [];
  for (const child of document.body.children) {
    if (!(child instanceof HTMLElement) || child.contains(palette) || child.hasAttribute('inert') || Number(getComputedStyle(child).zIndex) > 50) continue;
    child.setAttribute('inert', '');
    made.push(child);
  }
  return () => made.forEach((el) => el.removeAttribute('inert'));
}

export function CommandPaletteHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(COMMAND_PALETTE_EVENT, show);
    return () => window.removeEventListener(COMMAND_PALETTE_EVENT, show);
  }, []);
  return open ? <CommandPalette onClose={() => setOpen(false)} /> : null;
}

function CommandPalette({ onClose }: { onClose: () => void }) {
  const t = useT();
  const fmt = useFormat();
  // The visible part of the page, so that the commands keep the room an on-screen keyboard leaves.
  const visible = useVisibleHeight();
  // Android Back (and the web Back) close the palette first, like any other layer.
  useBackButtonLayer(BACK_DEPTH.palette, () => {
    onClose();
    return true;
  });
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const listId = useId();
  const optionId = (i: number) => `${listId}-${i}`;
  // The calendars may change under it (a sync); the commands follow.
  const calendars = useData((s) => s.calendars);
  const commands = useMemo(() => buildCommands(t), [t, calendars]); // eslint-disable-line react-hooks/exhaustive-deps
  const items = useMemo(() => paletteItems(commands, query, t, fmt), [commands, query, t, fmt]);
  const current = Math.min(active, Math.max(0, items.length - 1));

  // Taken while rendering, once: a strict-mode double run of the effect would otherwise find the input itself focused.
  const openerRef = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const opener = openerRef.current;
    setPaletteOpen(true);
    const release = dialog.current ? inertBehind(dialog.current) : () => {};
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      setPaletteOpen(false);
      // Before the focus goes back: an inert element cannot take it.
      release();
      // The focus goes back to where it was, unless the command moved it to a dialog of its own.
      if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    document.getElementById(optionId(current))?.scrollIntoView?.({ block: 'nearest' });
  }, [current, items]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = (command: Command | undefined) => {
    if (!command) return;
    onClose();
    // After the palette has gone and given the focus back, so that a dialog the command opens keeps it.
    setTimeout(command.run, 0);
  };

  // Headings between groups, in the order the items come.
  const headed = items.map((c, i) => ({ c, i, heading: i === 0 || items[i - 1].group !== c.group ? c.group : null }));

  return createPortal(
    <div className="animate-fade fixed inset-0 z-50 flex items-start justify-center p-3 pt-[8vh] short:py-0! short:pr-[var(--safe-right)]! short:pl-[var(--safe-left)]! short:pt-[var(--safe-top)]!" style={{ background: 'var(--backdrop)', height: visible }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('palette.title')}
        tabIndex={-1}
        className="animate-pop bg-bg-elevated text-text shadow-elevated flex max-h-[80vh] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl outline-none short:max-h-full! short:rounded-none"
        onKeyDown={(e) => {
          // Tab stays between the field and the close button; the commands are reached with the arrows.
          if (e.key !== 'Tab') return;
          const stops = [...(dialog.current?.querySelectorAll<HTMLElement>('input, button:not([role="option"])') ?? [])];
          if (!stops.length) return;
          const at = stops.indexOf(document.activeElement as HTMLElement);
          const next = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : at === stops.length - 1 ? 0 : at + 1;
          e.preventDefault();
          stops[next].focus();
        }}
      >
        <div className="border-border-weak flex items-center gap-3 border-b px-4 tiny:border-b-0">
          <CommandIcon size={20} className="text-text-weak shrink-0" aria-hidden />
          <input
            ref={input}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive(Math.min(items.length - 1, current + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive(Math.max(0, current - 1));
              } else if (e.key === 'Home' && e.ctrlKey) {
                e.preventDefault();
                setActive(0);
              } else if (e.key === 'End' && e.ctrlKey) {
                e.preventDefault();
                setActive(Math.max(0, items.length - 1));
              } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                run(items[current]);
              }
            }}
            placeholder={t('palette.placeholder')}
            aria-label={t('palette.title')}
            role="combobox"
            aria-expanded={items.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={items.length > 0 ? optionId(current) : undefined}
            autoComplete="off"
            spellCheck={false}
            className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none tiny:h-10"
          />
          <button type="button" aria-label={t('common.close')} className="text-text-weak hover:bg-bg-weak flex items-center justify-center rounded-lg p-1.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11 tiny:min-h-8! tiny:min-w-8! tiny:p-1" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div id={listId} role="listbox" aria-label={t('palette.title')} className="min-h-0 flex-1 overflow-y-auto p-2 tiny:p-0.5">
          {items.length === 0 ? (
            <p className="text-text-weak px-3 py-6 text-center">{t('palette.empty')}</p>
          ) : (
            headed.map(({ c, i, heading }) => (
              <div key={c.id} role="presentation">
                {heading && (
                  <h3 role="presentation" className="text-text-weak px-3 pt-2 pb-1 text-xs font-semibold tracking-wide uppercase tiny:hidden">
                    {heading}
                  </h3>
                )}
                <button
                  id={optionId(i)}
                  type="button"
                  role="option"
                  aria-selected={current === i}
                  tabIndex={-1}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => run(c)}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left tiny:py-1 ${current === i ? 'bg-bg-weak' : ''}`}
                >
                  {c.id === 'print' && <Printer size={16} className="text-text-weak shrink-0" aria-hidden />}
                  {c.color && <span className="size-2.5 shrink-0 rounded-full" style={{ background: calendarColor(c.color) }} aria-hidden />}
                  <span className="min-w-0 flex-1 truncate">{c.label}</span>
                  {c.hint && (
                    <kbd className="bg-bg-weak border-border-weak shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-xs" aria-hidden>
                      {c.hint}
                    </kbd>
                  )}
                </button>
              </div>
            ))
          )}
        </div>
        <p className="text-text-hint border-border-weak border-t px-4 py-2 text-xs short:hidden">{t('palette.hint')}</p>
      </div>
    </div>,
    document.body,
  );
}
