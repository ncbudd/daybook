import { useEffect } from 'react';
import { canDeleteItems, useData } from '@/store/data';
import { useSettings, VIEWS } from '@/store/settings';
import { errorMessage, useUi } from '@/store/ui';
import { deleteOccurrence, openEditEvent, openNewTask, startNewEvent } from '@/lib/actions';
import { refreshNow } from '@/lib/autoSync';
import { t } from '@/i18n';
import { isModalOpen } from '@/components/ui/Modal';
import { isPanelOpen } from '@/components/ui/panelFocus';
import { isFabMenuOpen } from '@/components/layout/Fab';
import { openQuickAddEvent } from '@/daybook/QuickAddEvent';
import { isTaskCardOpen } from '@/daybook/TaskCard';
import { openCommandPalette } from '@/components/CommandPalette';
import { isPaletteOpen } from '@/components/paletteState';
import { openDatePicker } from '@/lib/commands';
import { undoLast } from '@/lib/undoStack';

/**
 * R: brings every account and feed up to date at once, although the app
 * does that by itself. Says nothing when it worked; a failure is said.
 */
export function refreshFromKey(): Promise<void> {
  return refreshNow().catch((err: unknown) => useUi.getState().toast(t('status.refreshFailed', { error: errorMessage(err) }), 'error'));
}

/** Keys pressed in a field, or anywhere in a form popover or menu, are not shortcuts. */
export function isTyping(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || !!el.closest?.('[data-form-layer]'));
}

function anyOverlayOpen() {
  const ui = useUi.getState();
  return !!(
    ui.eventEditor ||
    ui.taskEditor ||
    ui.settings ||
    ui.searchOpen ||
    ui.shortcutsOpen ||
    ui.scopePrompt ||
    ui.confirmPrompt ||
    ui.calendarDialog ||
    ui.accountDialog ||
    ui.subscriptionDialog ||
    ui.holidaysDialog ||
    // Dialogs without a slice in the ui store.
    isModalOpen() ||
    // The command palette: a layer of its own, not a Modal.
    isPaletteOpen() ||
    // Daybook: the drawer or tasks panel over the page on a phone.
    isPanelOpen() ||
    isTaskCardOpen() ||
    isFabMenuOpen()
  );
}

/** The calendar's keyboard shortcuts (the list is in ShortcutsDialog). The arrows step by the period on screen, as the swipe does. */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Daybook: Ctrl/Cmd+K opens the command palette; Ctrl/Cmd+Z undoes the last change (not in a field, where
      // the browser undoes the typing, and not under a dialog).
      if (!e.defaultPrevented && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && !anyOverlayOpen()) {
        const key = e.key.toLowerCase();
        if (key === 'k') {
          e.preventDefault();
          openCommandPalette();
          return;
        }
        if (key === 'z' && !isTyping(e) && undoLast()) {
          e.preventDefault();
          return;
        }
      }
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e) || anyOverlayOpen()) return;
      const ui = useUi.getState();
      const settings = useSettings.getState();
      // Letters are matched case-insensitively so Caps Lock does not break
      // them; Shift is what distinguishes "new task" from "new event".
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const view = VIEWS.find((v) => v.key.toLowerCase() === k || v.digit === k);
      // With an event's details open, E and Delete act on that event.
      const selected = ui.popover?.occurrence;
      const calendar = selected && useData.getState().calendars.find((c) => c.id === selected.calendarId);
      const editable = selected && !calendar?.readOnly;
      const deletable = selected && (!calendar || canDeleteItems(calendar));

      if (k === 't') ui.setDate(new Date());
      else if (k === 'ArrowLeft' || k === 'j') ui.step(-1);
      else if (k === 'ArrowRight' || k === 'k') ui.step(1);
      else if (view) ui.setView(view.id);
      else if (k === 'n' && e.shiftKey) openNewTask();
      else if (k === 'n' || k === 'c') {
        // The popover focuses its title at once; without this the letter would land in it.
        e.preventDefault();
        startNewEvent();
      }
      // Daybook: quick add an event from one line.
      else if (k === 'q') {
        e.preventDefault();
        openQuickAddEvent();
      }
      else if (k === 'e' && editable) openEditEvent(selected);
      else if ((k === 'Delete' || k === 'Backspace') && deletable) void deleteOccurrence(selected);
      // Daybook: Shift+G goes to a typed date (D is the day view).
      else if (k === 'g' && e.shiftKey) {
        e.preventDefault();
        openDatePicker();
      } else if (k === '/') {
        e.preventDefault();
        ui.setSearch(true);
      } else if (k === 'g') settings.update({ tasksPanelOpen: !settings.tasksPanelOpen });
      else if (k === 'r') void refreshFromKey();
      else if (k === 's') ui.openSettings('general');
      else if (k === '?') ui.setShortcutsOpen(true);
      else if (k === 'Escape') {
        ui.openPopover(null);
        // The quick-create form closes itself on Escape, asking first when something was typed.
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
