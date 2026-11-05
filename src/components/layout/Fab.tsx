import { useEffect, useState } from 'react';
import { CalendarPlus, ListTodo, Plus, Sparkles } from 'lucide-react';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { useT } from '@/i18n';
import { nextSlot } from '@/lib/date';
import { openNewEvent, openNewTask } from '@/lib/actions';
import { openQuickAddEvent } from '@/daybook/QuickAddEvent';

/**
 * The round "new" button over the calendar on phones, where the sidebar's
 * button is out of sight. It sits above the bar of views (ViewBar, 3.5rem
 * tall plus the gesture area), at the same distance from it as from the
 * screen's edge.
 *
 * Daybook: as in Google Calendar, a tap opens a short menu (event, task,
 * quick add) above the button, over a scrim; a tap on the scrim, the button
 * again or Escape closes it.
 */
export function Fab() {
  const t = useT();
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  if (!mobile) return null;

  const choose = (run: () => void) => () => {
    setOpen(false);
    run();
  };
  const options = [
    { label: 'Quick add event', icon: <Sparkles size={20} />, run: openQuickAddEvent },
    { label: t('sidebar.newTask'), icon: <ListTodo size={20} />, run: () => openNewTask() },
    { label: t('sidebar.newEvent'), icon: <CalendarPlus size={20} />, run: () => openNewEvent(nextSlot()) },
  ];

  return (
    <>
      {open && <div data-fab-scrim className="fixed inset-0 z-20 bg-black/30" onClick={() => setOpen(false)} aria-hidden />}
      {open && (
        <div role="menu" aria-label={t('sidebar.newEvent')} className="fixed right-4 bottom-[calc(3.5rem+1rem+3.5rem+0.75rem+var(--safe-bottom))] z-30 flex flex-col items-end gap-3">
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
        type="button"
        aria-label={open ? t('common.close') : t('sidebar.newEvent')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="bg-primary text-primary-contrast shadow-elevated fixed right-4 bottom-[calc(3.5rem+1rem+var(--safe-bottom))] z-30 flex h-14 w-14 items-center justify-center rounded-2xl"
      >
        <Plus size={26} strokeWidth={2.5} className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-45' : ''}`} />
      </button>
    </>
  );
}
