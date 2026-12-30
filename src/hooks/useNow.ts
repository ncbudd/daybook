import { useEffect, useState } from 'react';

interface Clock {
  listeners: Set<(now: Date) => void>;
  first?: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setInterval>;
  onVisible: () => void;
  stop: () => void;
}

/** Shared refcounted clocks per interval so N subscribers share one timer and one visibility listener. */
const clocks = new Map<number, Clock>();

function subscribeClock(intervalMs: number, listener: (now: Date) => void): () => void {
  let clock = clocks.get(intervalMs);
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
      if (document.visibilityState === 'hidden') return stop();
      tick();
      start();
    };
    const entry: Clock = { listeners, onVisible, stop };
    if (document.visibilityState !== 'hidden') start();
    document.addEventListener('visibilitychange', onVisible);
    clock = entry;
    clocks.set(intervalMs, clock);
  }
  clock.listeners.add(listener);
  return () => {
    clock.listeners.delete(listener);
    if (clock.listeners.size > 0) return;
    clock.stop();
    document.removeEventListener('visibilitychange', clock.onVisible);
    clocks.delete(intervalMs);
  };
}

/** Current time, refreshed every `intervalMs` (default: each minute). */
export function useNow(intervalMs = 60000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => subscribeClock(intervalMs, setNow), [intervalMs]);
  return now;
}
