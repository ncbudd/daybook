import { afterEach, describe, expect, it, vi } from 'vitest';
import { useUi } from './ui';

afterEach(() => {
  vi.useRealTimers();
  useUi.setState({ toasts: [], scopePrompt: null });
});

describe('askScope', () => {
  it('answers a question still open with null when another comes, so its asker is not left waiting', async () => {
    const first = useUi.getState().askScope('edit');
    const second = useUi.getState().askScope('delete');
    await expect(first).resolves.toBeNull();
    expect(useUi.getState().scopePrompt?.kind).toBe('delete');
    useUi.getState().scopePrompt!.resolve('all');
    await expect(second).resolves.toBe('all');
  });
});

describe('toasts', () => {
  it('keeps an Undo toast through a burst of plain ones', () => {
    vi.useFakeTimers();
    const ui = useUi.getState();
    ui.toast('Event deleted', 'info', { label: 'Undo', run: () => {} });
    for (const m of ['a', 'b', 'c', 'd']) ui.toast(m);
    const messages = useUi.getState().toasts.map((t) => t.message);
    expect(messages).toHaveLength(4);
    expect(messages[0]).toBe('Event deleted');
    expect(messages).toEqual(['Event deleted', 'b', 'c', 'd']);
  });

  it('drops the oldest when all of them offer an action', () => {
    vi.useFakeTimers();
    const ui = useUi.getState();
    for (const m of ['a', 'b', 'c', 'd', 'e']) ui.toast(m, 'info', { label: 'Undo', run: () => {} });
    expect(useUi.getState().toasts.map((t) => t.message)).toEqual(['b', 'c', 'd', 'e']);
  });
});
