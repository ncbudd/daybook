import { useEffect, useState } from 'react';

interface Clock {
  listeners: Set<(now: Date) => void>;
  first?: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setInterval>;
  onVisible: () => void;
  stop: () => void;
}

/** Shared refcounted clocks per interval (and kind) so N subscribers share one timer and one visibility listener. */
const clocks = new Map<string, Clock>();

function subscribeClock(intervalMs: number, whileHidden: boolean, listener: (now: Date) => void): () => void {
  const key = `${intervalMs}${whileHidden ? ' hidden too' : ''}`;
  let clock = clocks.get(key);
  if (!clock) {
    const listeners = new Set<(now: Date) => void>();
    const tick = () => {
      const now = new Date();
      for (const fn of listeners) fn(now);
    };
    const stop = () => {
      if (entry.first !== undefined) clearTimeout(entry.first);
      if (entry.timer !== undefined) clearInterval(entry.timer);
      entry.first = entry.timer = undefined;
    };
    const start = () => {
      stop();
      // Align the first tick with the next minute boundary.
      entry.first = setTimeout(
        () => {
          entry.first = undefined;
          tick();
          entry.timer = setInterval(tick, intervalMs);
        },
        intervalMs - (Date.now() % intervalMs),
      );
    };
    // A page nobody sees does not wake up every minute to draw a clock; back on screen it is right at once.
    const onVisible = () => {
      if (document.visibilityState === 'hidden') return whileHidden ? undefined : stop();
      tick();
      start();
    };
    const entry: Clock = { listeners, onVisible, stop };
    if (whileHidden || document.visibilityState !== 'hidden') start();
    document.addEventListener('visibilitychange', onVisible);
    clock = entry;
    clocks.set(key, clock);
  }
  clock.listeners.add(listener);
  return () => {
    clock.listeners.delete(listener);
    if (clock.listeners.size > 0) return;
    clock.stop();
    document.removeEventListener('visibilitychange', clock.onVisible);
    clocks.delete(key);
  };
}

/** Current time, refreshed every `intervalMs` (default: each minute); `whileHidden`: on a page nobody sees too (its title can still be read). */
export function useNow(intervalMs = 60000, whileHidden = false): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => subscribeClock(intervalMs, whileHidden, setNow), [intervalMs, whileHidden]);
  return now;
}
