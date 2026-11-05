// Daybook (Android): the update prompt and the "Check for updates" row.
import { useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useUi } from '@/store/ui';
import { AppUpdate, checkDue, formatSize, noteChecked, updatesAvailable, type UpdateInfo } from './appUpdate';

async function install(info: UpdateInfo) {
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

/** On start (at most every 6 hours): offers an update if there is one. Silent when there is none or the check fails. */
export function useUpdateCheck(): void {
  useEffect(() => {
    if (!updatesAvailable || !checkDue()) return;
    const timer = setTimeout(() => {
      void AppUpdate.check()
        .then((info) => {
          noteChecked();
          if (info.available) offer(info);
        })
        .catch(() => {});
    }, 5000);
    return () => clearTimeout(timer);
  }, []);
}

/** Settings → About: the version on the phone and a button to look for a newer one. */
export function UpdateRow() {
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [error, setError] = useState('');
  if (!updatesAvailable) return null;
  const check = async () => {
    setBusy(true);
    setError('');
    try {
      const found = await AppUpdate.check();
      noteChecked();
      setInfo(found);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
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
          {error && <div className="text-danger text-[0.8125rem]">{error}</div>}
        </div>
        {info?.available ? (
          <Button size="sm" variant="primary" icon={<Download size={14} />} onClick={() => void install(info)}>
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
