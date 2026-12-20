import { useEffect, useState } from 'react';

interface Clock {
  listeners: Set<(now: Date) => void>;
  first?: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setInterval>;
  onVisible: () => void;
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
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    const entry: Clock = { listeners, onVisible };
    // Align the first tick with the next minute boundary.
    entry.first = setTimeout(
      () => {
        entry.first = undefined;
        tick();
        entry.timer = setInterval(tick, intervalMs);
      },
      intervalMs - (Date.now() % intervalMs),
    );
    document.addEventListener('visibilitychange', onVisible);
    clock = entry;
    clocks.set(intervalMs, clock);
  }
  clock.listeners.add(listener);
  return () => {
    clock.listeners.delete(listener);
    if (clock.listeners.size > 0) return;
    if (clock.first !== undefined) clearTimeout(clock.first);
    if (clock.timer !== undefined) clearInterval(clock.timer);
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
