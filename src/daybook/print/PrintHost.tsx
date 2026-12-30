// Mounts the paper layout into document.body synchronously on beforeprint and
// removes it on afterprint. Preloads PrintView once idle so Ctrl+P needs no
// async wait when the browser asks for the page.
import { useEffect, useRef, useState, type ComponentType } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { isNative } from '@/lib/platform';
import { onPrint } from './print';

type Load = () => Promise<ComponentType>;

const loadPrintView: Load = () => import('./PrintView').then((m) => m.PrintView);

function scheduleIdle(fn: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(fn, { timeout: 2000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(fn, 0);
  return () => window.clearTimeout(id);
}

export function PrintHost({ load = loadPrintView }: { load?: Load }) {
  const [printing, setPrinting] = useState(false);
  const viewRef = useRef<ComponentType | null>(null);

  useEffect(() => {
    if (isNative) return;
    let loading: Promise<void> | undefined;
    const prepare = () => {
      if (viewRef.current) return undefined;
      loading ??= load()
        .then((loaded) => {
          viewRef.current = loaded;
        })
        .catch(() => {
          // Offline before the file was cached: printing shows the screen this once, and the next try loads it again.
          loading = undefined;
        });
      return loading;
    };
    const cancelIdle = scheduleIdle(() => void prepare());
    const takeBack = onPrint(prepare);

    const onBeforePrint = () => {
      if (!viewRef.current) return void prepare();
      document.body.dataset.printing = '';
      flushSync(() => setPrinting(true));
    };
    const onAfterPrint = () => {
      delete document.body.dataset.printing;
      flushSync(() => setPrinting(false));
    };

    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      cancelIdle();
      takeBack();
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      delete document.body.dataset.printing;
    };
  }, [load]);

  const View = viewRef.current;
  if (isNative || !printing || !View) return null;
  return createPortal(
    <div id="print-root">
      <View />
    </div>,
    document.body,
  );
}
