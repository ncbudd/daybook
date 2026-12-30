// Daybook (Android): the update prompt, the signs that an update is waiting
// (a dot on the menu button, a menu item, a card in the sidebar), and the
// "Check for updates" row.
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { Download, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useUi } from '@/store/ui';
import { AppUpdate, checkDue, formatSize, noteChecked, updatesAvailable, type UpdateInfo } from './appUpdate';

/** The update found by the last check, while there is one. */
export const useAvailableUpdate = create<{ info: UpdateInfo | null }>(() => ({ info: null }));

/** When this session last asked the server. */
let lastLook = 0;
/** Coming back to the app looks again when the last look is this old. */
export const RELOOK_MS = 60 * 60 * 1000;

/** Asks the server; remembers what it says. `offerIt`: also say so in a toast (the 6-hourly start-up check). */
export async function lookForUpdate(offerIt = false): Promise<UpdateInfo | null> {
  lastLook = Date.now();
  try {
    const info = await AppUpdate.check();
    noteChecked();
    useAvailableUpdate.setState({ info: info.available ? info : null });
    if (info.available && offerIt) offer(info);
    return info;
  } catch {
    return null;
  }
}

export async function install(info: UpdateInfo) {
  try {
    await AppUpdate.install({ url: info.url, sha256: info.sha256 });
  } catch (err) {
    useUi.getState().toast(err instanceof Error ? err.message : String(err), 'error');
  }
}

function offer(info: UpdateInfo) {
  useUi.getState().toast(`Daybook ${info.versionName} is available${info.size ? ` (${formatSize(info.size)})` : ''}.`, 'info', {
    label: 'Update',
    run: () => void install(info),
  });
}

/**
 * Looks for an update when the app starts and when it comes back to the
 * front (at most hourly), so the signs of a waiting update show without
 * asking. The toast comes at most every 6 hours.
 */
export function useUpdateCheck(): void {
  useEffect(() => {
    if (!updatesAvailable) return;
    const timer = setTimeout(() => void lookForUpdate(checkDue()), 5000);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastLook > RELOOK_MS) void lookForUpdate(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}

/** A small dot for a button whose menu has the update in it. */
export function UpdateDot() {
  const info = useAvailableUpdate((s) => s.info);
  if (!info) return null;
  return <span data-update aria-hidden className="bg-success ring-frame absolute -top-0.5 -left-1 h-2 w-2 rounded-full ring-2" />;
}

/** The menu item that installs the update, first in the menu; none without one. */
export function useUpdateMenuItems() {
  const info = useAvailableUpdate((s) => s.info);
  if (!info) return [];
  return [
    { label: `Update to ${info.versionName}`, icon: <Download size={16} className="text-success" />, onSelect: () => void install(info) },
    'separator' as const,
  ];
}

/** The sidebar's card: an update is waiting, with the button that installs it. */
export function UpdateCard() {
  const info = useAvailableUpdate((s) => s.info);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  if (!info) return null;
  return (
    <div className="border-frame-border mx-3 mb-2 flex items-center gap-3 rounded-xl border px-3 py-2.5">
      <Download size={18} className="text-success shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 text-[0.8125rem] leading-snug">
        <div className="font-semibold">Update available</div>
        <div className="text-frame-weak truncate">
          Daybook {info.versionName}
          {info.size ? ` · ${formatSize(info.size)}` : ''}
        </div>
      </div>
      <Button
        size="sm"
        variant="primary"
        loading={busy}
        onClick={() => {
          if (busyRef.current) return;
          busyRef.current = true;
          setBusy(true);
          void install(info).finally(() => {
            busyRef.current = false;
            setBusy(false);
          });
        }}
      >
        Update
      </Button>
    </div>
  );
}

/** Settings → About: the version on the phone and a button to look for a newer one. */
export function UpdateRow() {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const waiting = useAvailableUpdate((s) => s.info);
  const [checked, setChecked] = useState<UpdateInfo | null>(null);
  const [error, setError] = useState('');
  const info = checked ?? waiting;
  if (!updatesAvailable) return null;
  const check = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const found = await AppUpdate.check();
      noteChecked();
      useAvailableUpdate.setState({ info: found.available ? found : null });
      setChecked(found);
    } catch (err) {
      console.warn('Update check failed', err);
      setError('Couldn’t check for updates. Check your connection.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const runInstall = () => {
    if (!info || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void install(info).finally(() => {
      busyRef.current = false;
      setBusy(false);
    });
  };
  return (
    <div className="border-border-weak flex flex-col gap-2 border-b py-3 sm:py-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-semibold">Updates</div>
          <div className="text-text-weak text-[0.8125rem]">
            {info
              ? info.available
                ? `Daybook ${info.versionName} is available (you have ${info.installedName}).`
                : `You have the latest version (${info.installedName}).`
              : 'Daybook updates itself from your own server, updates.ncbudd.org.'}
          </div>
          {error && <div role="alert" className="text-danger text-[0.8125rem]">{error}</div>}
        </div>
        {info?.available ? (
          <Button size="sm" variant="primary" loading={busy} icon={<Download size={14} />} onClick={runInstall}>
            Update
          </Button>
        ) : (
          <Button size="sm" variant="outline" loading={busy} icon={<RefreshCw size={14} />} onClick={() => void check()}>
            Check for updates
          </Button>
        )}
      </div>
      {info?.available && info.notes && <p className="text-text-weak text-[0.8125rem] whitespace-pre-line">{info.notes}</p>}
    </div>
  );
}
