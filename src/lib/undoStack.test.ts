import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { clearUndo, nextUndoMessage, registerUndo, UNDO_WINDOW_MS, undoable, undoKeyHint, undoLast } from './undoStack';

beforeEach(() => {
  useSettings.setState({});
  useUi.setState({ toasts: [] });
  clearUndo();
});
afterEach(() => {
  clearUndo();
  useUi.setState({ toasts: [] });
});

describe('undo stack', () => {
  it('undoes the newest action first, then the one before', () => {
    const order: string[] = [];
    registerUndo('first', () => order.push('first'), 1000);
    registerUndo('second', () => order.push('second'), 2000);
    expect(nextUndoMessage(3000)).toBe('second');
    expect(undoLast(3000)).toBe(true);
    expect(undoLast(3000)).toBe(true);
    expect(undoLast(3000)).toBe(false);
    expect(order).toEqual(['second', 'first']);
  });

  it('lets an action expire after a minute', () => {
    const run = vi.fn();
    registerUndo('old', run, 1000);
    expect(undoLast(1000 + UNDO_WINDOW_MS + 1)).toBe(false);
    expect(run).not.toHaveBeenCalled();
    registerUndo('edge', run, 5000);
    expect(undoLast(5000 + UNDO_WINDOW_MS)).toBe(true);
    expect(run).toHaveBeenCalledOnce();
  });

  it('drops an expired entry but keeps the fresh one after it', () => {
    const a = vi.fn();
    const b = vi.fn();
    registerUndo('a', a, 0);
    registerUndo('b', b, 50_000);
    // 70 s on: a has expired, b has not.
    expect(undoLast(70_000)).toBe(true);
    expect(b).toHaveBeenCalledOnce();
    expect(undoLast(70_000)).toBe(false);
    expect(a).not.toHaveBeenCalled();
  });

  it('does not undo twice: the toast button and the key share one entry', () => {
    const run = vi.fn();
    const button = registerUndo('x', run);
    button();
    expect(undoLast()).toBe(false);
    expect(run).toHaveBeenCalledOnce();
  });

  it('closes the toast of the action it undoes and says what it undid', () => {
    const run = vi.fn();
    const action = undoable('Event deleted', { label: 'Undo', run });
    useUi.getState().toast('Event deleted', 'success', action);
    expect(useUi.getState().toasts).toHaveLength(1);
    expect(undoLast()).toBe(true);
    expect(run).toHaveBeenCalledOnce();
    expect(useUi.getState().toasts.map((x) => x.message)).toEqual(['Undone: Event deleted']);
  });

  it('puts the key beside the Undo of a toast, as the platform writes it', () => {
    expect(undoKeyHint('Win32')).toBe('Ctrl+Z');
    expect(undoKeyHint('MacIntel')).toBe('⌘Z');
    expect(undoable('m', { label: 'Undo', run: () => {} }).hint).toBeTruthy();
  });

  it('keeps at most twenty entries', () => {
    for (let i = 0; i < 25; i++) registerUndo(`m${i}`, () => {});
    let n = 0;
    while (undoLast()) n++;
    expect(n).toBe(20);
  });
});

describe('an undo that takes time', () => {
  const last = () => useUi.getState().toasts.at(-1)?.message;
  it('is said once it is done, and not when it was refused', async () => {
    let done!: (ok: boolean) => void;
    registerUndo('Event deleted', () => new Promise<boolean>((r) => (done = r)));
    undoLast();
    expect(last()).toBeUndefined();
    done(true);
    await vi.waitFor(() => expect(last()).toBe('Undone: Event deleted'));

    useUi.setState({ toasts: [] });
    registerUndo('Event saved', () => Promise.resolve(false));
    undoLast();
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toBeUndefined();
  });
});
