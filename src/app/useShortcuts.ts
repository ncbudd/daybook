import { useEffect } from 'react';
import { canDeleteItems, useData } from '@/store/data';
import { useSettings, VIEWS } from '@/store/settings';
import { errorMessage, useUi } from '@/store/ui';
import { openEditEvent, openNewTask, startNewEvent } from '@/lib/actions';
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
import { addDays } from 'date-fns';
import { deleteAndGoOn, selectEvent } from '@/daybook/eventKeys';
import { keyboardPhone } from '@/hooks/useKeyboardPhone';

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

/**
 * A keyboard phone's own keys (hooks/useKeyboardPhone.ts), before the usual
 * ones: J and K go from event to event, and so do the up and down arrows; in
 * the month the arrows move the chosen day and Enter opens it. H and L turn
 * the page, for a keyboard without arrows. True when the key was one of them.
 */
function phoneKey(k: string, e: KeyboardEvent): boolean {
  const ui = useUi.getState();
  if (e.shiftKey) return false;
  // Without Ctrl, which a phone's keyboard may not have. Over an event's sheet too, as Ctrl+Z: the message that offers it shows there.
  if (k === 'u') {
    undoLast();
    return true;
  }
  // With an event's sheet up the keys are the sheet's; J and K, which turn the page elsewhere, do nothing.
  if (ui.popover) return k === 'j' || k === 'k';
  const month = ui.view === 'month';
  const days = month ? { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, h: -1, l: 1 }[k] : undefined;
  // Not remembered for Back, which would otherwise walk through every day passed on the way.
  if (days) {
    ui.setDate(addDays(ui.date, days), { history: false });
    // Enter is for the day chosen now, not for the button tapped before (another day, Today).
    (document.activeElement as HTMLElement | null)?.blur?.();
  }
  else if (month && k === 'Enter' && !(e.target as HTMLElement | null)?.closest?.('button, a, [role="button"]')) ui.goTo(ui.date, 'day');
  else if (k === 'h' || k === 'l') ui.step(k === 'h' ? -1 : 1);
  else if (k === 'j' || k === 'k') selectEvent(k === 'j' ? 1 : -1);
  // With no event further the arrow scrolls, as it always does.
  else if (k === 'ArrowDown' || k === 'ArrowUp') return selectEvent(k === 'ArrowDown' ? 1 : -1);
  else if (k === 'n') openQuickAddEvent();
  else return false;
  return true;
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
      if (keyboardPhone() && phoneKey(k, e)) {
        e.preventDefault();
        return;
      }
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
      else if ((k === 'Delete' || k === 'Backspace') && deletable) void deleteAndGoOn(selected);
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
