// Daybook: what runs alongside the app on a Daybook server.
//
// - The first run adds the server-managed Fastmail account (no welcome screen).
// - A session that ends while the app is open (expired, or signed out from
//   another device) shows a bar to sign in again; nothing is reloaded under an
//   open editor.
// - A notice from the sign-in (a recovery code was used) is shown once.
import { useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { isBackendError } from '@/lib/backend/types';
import { useData } from '@/store/data';
import { useUi } from '@/store/ui';
import { SIGNED_OUT_EVENT } from './api';
import { ensureManagedAccount } from './account';
import { startBirthdaySync } from './birthdays';
import { daybookMode, takeStartNotice } from './mode';

/** Starts the first run once the stored data is loaded; resolves the welcome screen away. */
export function useDaybookStart(): void {
  const hydrated = useData((s) => s.hydrated);
  // The generated birthdays calendar follows the contacts (a no-op until it is switched on in Settings).
  useEffect(() => startBirthdaySync(), []);
  useEffect(() => {
    if (!daybookMode().enabled || !hydrated) return;
    void ensureManagedAccount()
      .then((result) => {
        if (result === 'no-fastmail') {
          useUi.getState().toast('No Fastmail login is set on the server yet. Add it in Settings → Account & storage, or in the server’s environment.', 'error');
        }
      })
      .catch((err: unknown) => {
        // A refused login here is the server's app password, not anything typed in this browser.
        const text = isBackendError(err, 'auth')
          ? 'Fastmail refused the app password kept on the server. Set a new one in Settings → Account & storage → Fastmail connection.'
          : `Couldn't connect to Fastmail: ${err instanceof Error ? err.message : String(err)}`;
        useUi.getState().toast(text, 'error');
      });
    const notice = takeStartNotice();
    if (notice) useUi.getState().toast(notice, 'info');
  }, [hydrated]);
}

export function DaybookSignedOutBar() {
  const [signedOut, setSignedOut] = useState(false);
  useEffect(() => {
    if (!daybookMode().enabled) return;
    const onSignedOut = () => setSignedOut(true);
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, []);
  if (!signedOut) return null;
  return (
    <div role="alert" className="bg-bg-elevated text-text border-border pb-safe flex shrink-0 flex-wrap items-center justify-center gap-3 border-t px-4 py-3">
      <p className="text-sm">Your Daybook session ended. Changes you make are kept on this device; sign in again to sync them.</p>
      <Button size="sm" variant="primary" icon={<KeyRound size={14} />} onClick={() => window.location.reload()}>
        Sign in again
      </Button>
    </div>
  );
}
