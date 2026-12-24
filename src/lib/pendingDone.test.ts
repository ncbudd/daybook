import { describe, expect, it, vi } from 'vitest';
import { drainPendingDone, takePendingDone, type DoneOutcome, type PendingDoneDeps } from './pendingDone';
import type { PendingDoneItem } from './nativeReminders';

vi.setConfig({ testTimeout: 20_000 });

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

  it('does not let a task that waits for a sync hold up the others, and keeps the order of one task', async () => {
    const d = deps({});
    d.take = async () => ({ items: [{ id: 'a', cal: 'c', uid: 'waits', due: 1 }, { id: 'b', cal: 'c', uid: 'waits', due: 2 }, { id: 'c', cal: 'c', uid: 'ready', addedAt: 7 }] });
    let arrive = (_: DoneOutcome) => {};
    d.done = vi.fn((_cal, uid, due) => (uid === 'waits' && due === 1 ? new Promise<DoneOutcome>((resolve) => (arrive = resolve)) : Promise.resolve<DoneOutcome>('done')));
    const run = drainPendingDone(d);
    await vi.waitFor(() => expect(d.acked).toEqual(['c']));
    expect(d.done).toHaveBeenCalledTimes(2);
    expect(d.done).toHaveBeenCalledWith('c', 'ready', undefined, 7);
    arrive('done');
    await run;
    expect(d.acked).toEqual(['c', 'a', 'b']);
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

  it('acks missing tasks immediately when calendar is gone or account already synced after item.at', async () => {
    const { useData } = await import('@/store/data');
    const { taskDoneOutcome } = await import('@/daybook/incoming');
    useData.setState({
      hydrated: true,
      accounts: [{ id: 'acc', kind: 'caldav', name: 'Fastmail', useProxy: false, lastSync: 5000 } as never],
      calendars: [{ id: 'acc|cal1', accountId: 'acc', remoteId: 'cal1', name: 'Tasks', color: '#2d772a', components: ['VTODO'], readOnly: false, visible: true, order: 0 }],
      objects: { 'acc|cal1': {} },
      syncing: {},
    });
    const acked: string[] = [];
    await drainPendingDone({
      take: async () => ({
        items: [
          { id: 'gone-cal', cal: 'deleted-acc|cal', uid: 'u1', at: 1000 },
          { id: 'synced-gone', cal: 'acc|cal1', uid: 'u2', at: 2000 },
        ],
      }),
      ack: async (ids) => {
        acked.push(...ids);
      },
      done: (cal, uid, due, at) => taskDoneOutcome(cal, uid, due, 5000, at),
    });
    expect(acked).toEqual(['gone-cal', 'synced-gone']);
  });
});
