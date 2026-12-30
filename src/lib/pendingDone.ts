// Daybook: Done tapped on a task's notification that the phone left to the app
// (a calendar kept on the device, a rule the phone does not know: reminders/TaskDoneWorker.java).
// The phone keeps each one queued (reminders/PendingDone.java) until the app
// acknowledges it, so a Done is never lost when the app is closed, or cannot
// find the task yet (the first sync is still running), while working through them.
import { NativeReminders, type PendingDoneItem } from './nativeReminders';

/** What became of one Done: only `done` and `already` take it off the phone's queue. */
export type DoneOutcome = 'done' | 'already' | 'missing' | 'failed';

export interface PendingDoneDeps {
  take: () => Promise<{ items: PendingDoneItem[] }>;
  ack: (ids: string[]) => Promise<unknown>;
  done: (cal: string, uid: string, due?: number, at?: number) => Promise<DoneOutcome>;
}

const SYNCED_WAIT_MS = 5_000;

/**
 * Marks each waiting task done and acknowledges each that was done or turned
 * out done already. One the app could not find, or could not change, stays
 * queued for the next start or resume. Those of one task go one after the
 * other; a task that waits for the next sync does not hold up the others.
 */
export async function drainPendingDone(deps: PendingDoneDeps): Promise<void> {
  const { items } = await deps.take().catch(() => ({ items: [] as PendingDoneItem[] }));
  const byTask = new Map<string, PendingDoneItem[]>();
  for (const item of items ?? []) {
    const key = JSON.stringify([item.cal, item.uid]);
    byTask.set(key, [...(byTask.get(key) ?? []), item]);
  }
  await Promise.all([...byTask.values()].map((list) => drainTask(deps, list)));
}

async function drainTask(deps: PendingDoneDeps, items: PendingDoneItem[]): Promise<void> {
  for (const item of items) {
    let outcome: DoneOutcome;
    try {
      const at = item.at ?? item.addedAt;
      outcome = at !== undefined ? await deps.done(item.cal, item.uid, item.due, at) : await deps.done(item.cal, item.uid, item.due);
    } catch {
      outcome = 'failed';
    }
    if ((outcome === 'done' || outcome === 'already') && item.id) await deps.ack([item.id]).catch(() => {});
  }
}

/** Marks one waiting task done; also for the Dones the browser's worker kept (drainSwPendingDone). */
export const finishPendingDone: PendingDoneDeps['done'] = async (cal, uid, due, at) => {
  const [{ taskDoneOutcome }, { useData }] = await Promise.all([import('@/daybook/incoming'), import('@/store/data')]);
  const { hydrated, calendars, accounts, syncing } = useData.getState();
  const calendar = calendars.find((c) => c.id === cal);
  const account = accounts.find((a) => a.id === (calendar?.accountId ?? cal.split('|')[0]));
  const synced = hydrated && !!account && !syncing[account.id] && (account.kind !== 'caldav' || (account.lastSync ?? 0) > (at ?? 0));
  return taskDoneOutcome(cal, uid, due, synced ? SYNCED_WAIT_MS : undefined, at);
};

const nativeDeps: PendingDoneDeps = {
  take: () => NativeReminders.takePendingDone(),
  ack: (ids) => NativeReminders.ackPendingDone({ ids }),
  done: finishPendingDone,
};

let running: Promise<void> | null = null;
let again = false;

/**
 * Works through the queue; calls while a run is under way (the start, a
 * resume and the phone's `pendingDone` news can come together) make it look
 * once more when it is through, instead of a second run doing the same tasks.
 */
export function takePendingDone(deps: PendingDoneDeps = nativeDeps): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await drainPendingDone(deps);
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}
