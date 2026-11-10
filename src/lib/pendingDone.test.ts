import { describe, expect, it, vi } from 'vitest';
import { drainPendingDone, takePendingDone, type DoneOutcome, type PendingDoneDeps } from './pendingDone';
import type { PendingDoneItem } from './nativeReminders';

const items: PendingDoneItem[] = [
  { id: 'a', cal: 'c1', uid: 'one', due: 1 },
  { id: 'b', cal: 'c1', uid: 'two', due: 2 },
  { id: 'c', cal: 'c2', uid: 'three' },
  { id: 'd', cal: 'c2', uid: 'four' },
  { id: 'e', cal: 'c2', uid: 'five' },
];

function deps(outcomes: Record<string, DoneOutcome | Error>): PendingDoneDeps & { acked: string[] } {
  const acked: string[] = [];
  return {
    acked,
    take: vi.fn(async () => ({ items })),
    ack: vi.fn(async (ids: string[]) => {
      acked.push(...ids);
    }),
    done: vi.fn(async (_cal: string, uid: string) => {
      const outcome = outcomes[uid];
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }),
  };
}

describe('Done taps the phone left to the app', () => {
  it('acknowledges only what was done or done already; the rest waits for the next start', async () => {
    const d = deps({ one: 'done', two: 'missing', three: 'already', four: 'failed', five: new Error('store gone') });
    await drainPendingDone(d);
    expect(d.acked).toEqual(['a', 'c']);
    // Every one was tried, in order, with its due time.
    expect(d.done).toHaveBeenCalledTimes(5);
    expect(d.done).toHaveBeenNthCalledWith(1, 'c1', 'one', 1);
    expect(d.done).toHaveBeenNthCalledWith(3, 'c2', 'three', undefined);
  });

  it('keeps going when the queue or an acknowledgement cannot be reached', async () => {
    const d = deps({ one: 'done', two: 'done', three: 'done', four: 'done', five: 'done' });
    d.ack = vi.fn(async () => {
      throw new Error('bridge gone');
    });
    await expect(drainPendingDone(d)).resolves.toBeUndefined();
    expect(d.done).toHaveBeenCalledTimes(5);
    await expect(drainPendingDone({ ...d, take: async () => Promise.reject(new Error('no plugin')) })).resolves.toBeUndefined();
  });

  it('runs once at a time, and looks again when asked meanwhile', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const d = deps({ one: 'done', two: 'done', three: 'done', four: 'done', five: 'done' });
    d.done = vi.fn(async () => {
      await gate;
      return 'done' as const;
    });
    const first = takePendingDone(d);
    const second = takePendingDone(d);
    const third = takePendingDone(d);
    expect(second).toBe(first);
    expect(third).toBe(first);
    release();
    await first;
    // The first run and one more for the calls made while it ran, not one per call.
    expect(d.take).toHaveBeenCalledTimes(2);
  });
});
