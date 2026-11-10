// Daybook: what Ctrl/Cmd+Z undoes (ENH-2). Every action that offers an Undo
// toast (lib/actions.ts `applyWithUndo`) is registered here as well, so the
// keyboard reaches the same Undo after the toast is gone. An entry expires
// after a minute: a Ctrl+Z long after the fact must not undo something
// forgotten. Ctrl+Z takes the newest entry still valid, Undo on a toast
// takes its own; either one removes it, so nothing is undone twice.
import { t } from '@/i18n';
import { useUi, type Toast } from '@/store/ui';

/** How long an action can still be undone from the keyboard. */
export const UNDO_WINDOW_MS = 60_000;
/** How many entries are kept. */
const MAX_ENTRIES = 20;

interface UndoEntry {
  at: number;
  message: string;
  run: () => void;
}

let entries: UndoEntry[] = [];

function fresh(entry: UndoEntry, now: number): boolean {
  return now - entry.at <= UNDO_WINDOW_MS;
}

/**
 * Remembers an undo. The `run` returned is the one the toast's button gets: it
 * forgets the entry first, then runs `run`.
 */
export function registerUndo(message: string, run: () => void, now = Date.now()): () => void {
  entries = entries.filter((e) => fresh(e, now));
  const entry: UndoEntry = { at: now, message, run };
  const once = () => {
    entries = entries.filter((e) => e !== entry);
    run();
  };
  entry.run = once;
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
  return once;
}

/** The key that undoes, as the platform writes it. */
export function undoKeyHint(platform = typeof navigator === 'undefined' ? '' : navigator.platform): string {
  return /mac|iphone|ipad/i.test(platform) ? '⌘Z' : 'Ctrl+Z';
}

/** The toast action of an undoable change: the same Undo button, remembered for Ctrl+Z. */
export function undoable(message: string, action: NonNullable<Toast['action']>): NonNullable<Toast['action']> {
  return { ...action, run: registerUndo(message, action.run), hint: undoKeyHint() };
}

/** The message of the action Ctrl+Z would undo now, or null. */
export function nextUndoMessage(now = Date.now()): string | null {
  const entry = [...entries].reverse().find((e) => fresh(e, now));
  return entry?.message ?? null;
}

/**
 * Undoes the newest action that is still valid. False when there is none
 * (the key then does what it did before).
 */
export function undoLast(now = Date.now()): boolean {
  entries = entries.filter((e) => fresh(e, now));
  const entry = entries[entries.length - 1];
  if (!entry) return false;
  const run = entry.run;
  // Its toast, if still showing, has done its job.
  const ui = useUi.getState();
  const shown = ui.toasts.find((toast) => toast.action?.run === run);
  if (shown) ui.dismissToast(shown.id);
  run();
  ui.toast(t('undo.done', { what: entry.message }), 'info');
  return true;
}

/** Forgets every entry (tests; a sign-out). */
export function clearUndo(): void {
  entries = [];
}
