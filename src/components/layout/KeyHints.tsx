import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Menu } from '@/components/ui/Menu';
import { TOUCH_HIT } from '@/components/ui/touch';
import { openQuickAddEvent } from '@/daybook/QuickAddEvent';
import { useT } from '@/i18n';
import { useSettings, VIEWS } from '@/store/settings';
import { useUi } from '@/store/ui';

/** Whether the keyboard is on an event in the calendar (eventKeys.ts). */
function useOnEvent(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const look = () => setOn(!!document.activeElement?.closest('main [data-occ]'));
    // Focus leaves one event before it reaches the next: looked at once both are over.
    const later = () => queueMicrotask(look);
    document.addEventListener('focusin', look);
    document.addEventListener('focusout', later);
    return () => {
      document.removeEventListener('focusin', look);
      document.removeEventListener('focusout', later);
    };
  }, []);
  return on;
}

/**
 * Daybook: the line under the calendar on a keyboard phone, in place of the
 * bar of views and the + button (useKeyboardPhone.ts). It names the keys for
 * what is on screen. A finger can use it too: the view's name opens the list
 * of views, and "add", "tasks" and "keys" do what their key does.
 */
export function KeyHints() {
  const t = useT();
  const view = useUi((s) => s.view);
  const setView = useUi((s) => s.setView);
  const customDays = useSettings((s) => s.customDays);
  const onEvent = useOnEvent();
  const viewLabel = (id: (typeof VIEWS)[number]['id']) => t(`view.${id}`, { n: customDays });

  const hints: { keys: string; label: string; run?: () => void }[] = [];
  if (onEvent) hints.push({ keys: 'Enter', label: t('hint.open') }, { keys: 'E', label: t('hint.edit') }, { keys: '⌫', label: t('hint.delete') });
  else {
    if (view === 'month') hints.push({ keys: '← → ↑ ↓', label: t('hint.day') });
    else if (view !== 'agenda') hints.push({ keys: '← →', label: t('hint.page') });
    if (view !== 'year') hints.push({ keys: 'J K', label: t('hint.select') });
    hints.push({ keys: 'N', label: t('hint.add'), run: openQuickAddEvent });
    hints.push({ keys: 'G', label: t('nav.tasks').toLowerCase(), run: () => useSettings.getState().update({ tasksPanelOpen: true }) });
  }
  const hint = (h: (typeof hints)[number]) => {
    const text = (
      <span>
        <b className="text-frame-text font-semibold">{h.keys}</b> {h.label}
      </span>
    );
    return h.run ? (
      <button key={h.keys} type="button" onClick={h.run} className={`flex h-6 items-center ${TOUCH_HIT}`}>
        {text}
      </button>
    ) : (
      <span key={h.keys} className="flex h-6 items-center">
        {text}
      </span>
    );
  };

  return (
    <nav aria-label={t('nav.view')} data-key-hints className="bg-frame border-frame-border text-frame-weak pb-safe shrink-0 border-t px-2">
      <div className="flex h-6 items-center gap-3 overflow-hidden text-[0.6875rem] whitespace-nowrap">
        <Menu
          placement="top-start"
          trigger={
            <button type="button" className={`text-frame-text flex shrink-0 items-center gap-0.5 font-semibold ${TOUCH_HIT}`}>
              {viewLabel(view)}
              <ChevronDown size={12} aria-hidden />
            </button>
          }
          items={VIEWS.map((v) => ({ label: viewLabel(v.id), hint: v.key, checked: v.id === view, onSelect: () => setView(v.id) }))}
        />
        {/* With large text the hints that do not fit go to a second line, out of sight: whole ones, not half a word. */}
        <div className="flex h-6 min-w-0 flex-1 flex-wrap content-start justify-end gap-x-3 overflow-hidden">{hints.map(hint)}</div>
        {hint({ keys: '?', label: t('hint.keys'), run: () => useUi.getState().setShortcutsOpen(true) })}
      </div>
    </nav>
  );
}
