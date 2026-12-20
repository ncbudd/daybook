import { useEffect, useRef, useState } from 'react';
import { CalendarPlus, ListTodo, Plus, Sparkles } from 'lucide-react';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { useT } from '@/i18n';
import { nextSlot } from '@/lib/date';
import { openNewEvent, openNewTask } from '@/lib/actions';
import { BACK_DEPTH, useBackButtonLayer } from '@/components/onboarding/back';
import { openQuickAddEvent } from '@/daybook/QuickAddEvent';
import { FAB_ACTIONS, useSettings } from '@/store/settings';
import { BookmarkCheck } from 'lucide-react';
import { openTemplatePicker } from '@/daybook/eventActions';
import { templatesOf } from '@/daybook/templates';

let fabMenuOpen = false;

/** Whether the mobile FAB action menu is open. */
export function isFabMenuOpen(): boolean {
  return fabMenuOpen;
}

/**
 * The round "new" button over the calendar on phones, where the sidebar's
 * button is out of sight. It sits above the bar of views (ViewBar, 3.5rem
 * tall plus the gesture area), at the same distance from it as from the
 * screen's edge.
 *
 * Daybook: as in Google Calendar, a tap opens a short menu (event, task,
 * quick add) above the button, over a scrim; a tap on the scrim, the button
 * again or Escape closes it. Settings > General can make it start a new
 * event, a new task or a quick add straight away instead.
 */
export function Fab() {
  const t = useT();
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const stored = useSettings((s) => s.fabAction);
  const action = FAB_ACTIONS.includes(stored) ? stored : 'menu';
  // Daybook: "New from template…" once there is a template (src/daybook/templates.ts).
  const hasTemplates = useSettings((s) => templatesOf(s.eventTemplates).length > 0);
  const shown = mobile && open;
  useEffect(() => {
    if (!mobile && open) setOpen(false);
  }, [mobile, open]);
  // Android Back (and the web Back) close the menu first.
  useBackButtonLayer(
    BACK_DEPTH.sheet,
    () => {
      setOpen(false);
      return true;
    },
    shown,
  );
  // A keyboard opens the menu onto its first item; closing hands the focus back to the button.
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!shown) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const button = trigger.current;
    return () => {
      const now = document.activeElement;
      if (button?.isConnected && (!now || now === document.body || menu.current?.contains(now))) button.focus({ preventScroll: true });
    };
  }, [shown]);
  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    if (!items.length) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? (at + 1) % items.length : (at <= 0 ? items.length : at) - 1;
    items[next].focus();
  };
  useEffect(() => {
    fabMenuOpen = shown;
    return () => {
      fabMenuOpen = false;
    };
  }, [shown]);
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shown]);
  if (!mobile) return null;

  const choose = (run: () => void) => () => {
    setOpen(false);
    run();
  };
  const options = [
    ...(hasTemplates ? [{ key: 'template', label: t('template.newFrom'), icon: <BookmarkCheck size={20} />, run: openTemplatePicker }] : []),
    { key: 'quick', label: 'Quick add event', icon: <Sparkles size={20} />, run: openQuickAddEvent },
    { key: 'task', label: t('sidebar.newTask'), icon: <ListTodo size={20} />, run: () => openNewTask() },
    { key: 'event', label: t('sidebar.newEvent'), icon: <CalendarPlus size={20} />, run: () => openNewEvent(nextSlot()) },
  ];
  const direct = options.find((o) => o.key === action);

  return (
    <>
      {open && <div data-fab-scrim className="fixed inset-0 z-20" style={{ background: 'var(--backdrop)' }} onClick={() => setOpen(false)} aria-hidden />}
      {open && (
        <div ref={menu} onKeyDown={onMenuKey} role="menu" aria-label={t('sidebar.newEvent')} className="fixed right-2 bottom-[calc(3.5rem+1rem+3.5rem+0.25rem+var(--safe-bottom))] z-30 flex max-h-[calc(100%-3.5rem-1rem-3.5rem-0.25rem-var(--safe-bottom)-var(--safe-top)-0.5rem)] flex-col items-end gap-3 overflow-y-auto p-2">
          {options.map((o) => (
            <button
              key={o.label}
              type="button"
              role="menuitem"
              onClick={choose(o.run)}
              className="bg-bg-elevated text-text shadow-elevated flex h-12 items-center gap-3 rounded-2xl pr-5 pl-4 text-[0.9375rem] font-semibold"
            >
              <span className="text-primary">{o.icon}</span>
              {o.label}
            </button>
          ))}
        </div>
      )}
      <button
        ref={trigger}
        type="button"
        aria-label={open ? t('common.close') : (direct?.label ?? t('sidebar.newEvent'))}
        aria-haspopup={direct ? undefined : 'menu'}
        aria-expanded={direct ? undefined : open}
        onClick={direct ? direct.run : () => setOpen((v) => !v)}
        className="bg-primary text-primary-contrast shadow-elevated fixed right-4 bottom-[calc(3.5rem+1rem+var(--safe-bottom))] z-30 flex h-14 w-14 items-center justify-center rounded-2xl"
      >
        <Plus size={26} strokeWidth={2.5} className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-45' : ''}`} />
      </button>
    </>
  );
}
