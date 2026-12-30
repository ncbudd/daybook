// Print from a menu or the command palette. The paper view is a file of its own
// (PrintView.tsx), loaded once the app is idle: before that, or after a load
// that failed (offline), printing waits for it, or it would print the screen.
type Prepare = () => Promise<void> | undefined;

let prepare: Prepare | null = null;

/** PrintHost's: loads the paper view, or undefined when it is there. Returns how to take it back. */
export function onPrint(next: Prepare): () => void {
  prepare = next;
  return () => {
    if (prepare === next) prepare = null;
  };
}

export function printCalendar(): void {
  const loading = prepare?.();
  if (loading) void loading.then(() => window.print());
  else window.print();
}
