import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUi } from '@/store/ui';

beforeEach(() => {
  vi.useFakeTimers();
  useUi.setState({ toasts: [] });
});

afterEach(() => {
  vi.useRealTimers();
  useUi.setState({ toasts: [] });
});

describe('a toast that closes by itself', () => {
  it('closes when its time is up', () => {
    useUi.getState().toast('Event deleted', 'info', { label: 'Undo', run: () => {} });
    vi.advanceTimersByTime(7999);
    expect(useUi.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(2);
    expect(useUi.getState().toasts).toHaveLength(0);
  });

  it('waits while it is hovered or focused, and then has its whole time again', () => {
    useUi.getState().toast('Event deleted', 'info', { label: 'Undo', run: () => {} });
    const id = useUi.getState().toasts[0].id;
    vi.advanceTimersByTime(5000);
    useUi.getState().pauseToast(id);
    vi.advanceTimersByTime(60_000);
    expect(useUi.getState().toasts).toHaveLength(1);
    useUi.getState().resumeToast(id);
    vi.advanceTimersByTime(7999);
    expect(useUi.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(2);
    expect(useUi.getState().toasts).toHaveLength(0);
  });

  it('does not come back to life once closed by hand', () => {
    useUi.getState().toast('Saved', 'success');
    const id = useUi.getState().toasts[0].id;
    useUi.getState().dismissToast(id);
    useUi.getState().resumeToast(id);
    vi.advanceTimersByTime(10_000);
    expect(useUi.getState().toasts).toHaveLength(0);
  });
});
