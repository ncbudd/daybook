// Daybook: Done tapped on a task's notification that the phone left to the app
// (a repeating task, a calendar kept on the device: reminders/TaskDoneWorker.java).
// The phone keeps each one queued (reminders/PendingDone.java) until the app
// acknowledges it, so a Done is never lost when the app is closed, or cannot
// find the task yet (the first sync is still running), while working through them.
import { NativeReminders, type PendingDoneItem } from './nativeReminders';

/** What became of one Done: only `done` and `already` take it off the phone's queue. */
export type DoneOutcome = 'done' | 'already' | 'missing' | 'failed';

export interface PendingDoneDeps {
  take: () => Promise<{ items: PendingDoneItem[] }>;
  ack: (ids: string[]) => Promise<unknown>;
  done: (cal: string, uid: string, due?: number) => Promise<DoneOutcome>;
}

/**
 * Marks each waiting task done, one by one, and acknowledges each that was
 * done or turned out done already. One the app could not find, or could not
 * change, stays queued for the next start or resume.
 */
export async function drainPendingDone(deps: PendingDoneDeps): Promise<void> {
  const { items } = await deps.take().catch(() => ({ items: [] as PendingDoneItem[] }));
  for (const item of items ?? []) {
    let outcome: DoneOutcome;
    try {
      outcome = await deps.done(item.cal, item.uid, item.due);
    } catch {
      outcome = 'failed';
    }
    if ((outcome === 'done' || outcome === 'already') && item.id) await deps.ack([item.id]).catch(() => {});
  }
}

const nativeDeps: PendingDoneDeps = {
  take: () => NativeReminders.takePendingDone(),
  ack: (ids) => NativeReminders.ackPendingDone({ ids }),
  done: async (cal, uid, due) => (await import('@/daybook/incoming')).taskDoneOutcome(cal, uid, due),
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
