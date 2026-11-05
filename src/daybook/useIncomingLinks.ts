// Daybook: takes in the calendar files and links Daybook was opened with
// (incoming.ts): from Android's IncomingPlugin, from the installed web app's
// file handler (launchQueue) and protocol handler (?webcal=), once the stored
// data is loaded.
import { useEffect } from 'react';
import { registerPlugin } from '@capacitor/core';
import { isNative } from '@/lib/platform';
import { useData } from '@/store/data';
import { handleIncoming, type Incoming } from './incoming';

interface IncomingNative {
  /** What the app was started or brought back with, once; null when nothing. */
  take(): Promise<{ item: Incoming | null }>;
  addListener(event: 'incoming', fn: () => void): Promise<{ remove: () => Promise<void> }>;
}

const IncomingPlugin = registerPlugin<IncomingNative>('Incoming');

interface LaunchParams {
  files: { getFile: () => Promise<File> }[];
}

export function useIncomingLinks(): void {
  const hydrated = useData((s) => s.hydrated);
  useEffect(() => {
    if (!hydrated) return;
    // ?webcal=webcal%3A%2F%2F… from the protocol handler (public/manifest.webmanifest).
    const params = new URLSearchParams(window.location.search);
    const webcal = params.get('webcal');
    if (webcal) {
      params.delete('webcal');
      const rest = params.toString();
      history.replaceState(history.state, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
      handleIncoming({ kind: 'webcal', url: webcal });
    }
    // .ics files opened with the installed web app (the manifest's file_handlers).
    const queue = (window as unknown as { launchQueue?: { setConsumer: (fn: (p: LaunchParams) => void) => void } }).launchQueue;
    queue?.setConsumer(async (p) => {
      const file = await p.files?.[0]?.getFile();
      if (file) handleIncoming({ kind: 'ics', text: await file.text(), name: file.name });
    });
    if (!isNative) return;
    const takeOne = () =>
      void IncomingPlugin.take()
        .then(({ item }) => item && handleIncoming(item))
        .catch(() => {});
    takeOne();
    const sub = IncomingPlugin.addListener('incoming', takeOne);
    return () => void sub.then((h) => h.remove());
  }, [hydrated]);
}
