// Daybook: Settings → Account & storage, the part about the sign-in.
//
// Who is signed in and how, the browsers that are signed in (each can be
// signed out), and the Fastmail login the server keeps, which a trusted
// session can replace after typing the password and a code again.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { LogOut, MonitorSmartphone, RefreshCw, ShieldCheck } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { GroupHeading } from '@/components/account/shared';
import { daybookApi, DaybookError, DaybookUnreachable, type FastmailStatus, type SessionEntry } from './api';
import { ensureManagedAccount, managedAccount, noteManagedLoginChanged } from './account';
import { readMarker, setSignOutPending, stopKeeping, wipeLocalData } from './device';
import { daybookMode } from './mode';
import { outboxEntries } from '@/store/outbox';
import { useUi } from '@/store/ui';
import { useFormat } from '@/hooks/useFormat';

/** A moment in the app's own date and time format (Settings: language, 12/24 h). */
function useDateTime() {
  const fmt = useFormat();
  return (ms: number) => `${fmt.date(new Date(ms), { dateStyle: 'medium' })}, ${fmt.time(new Date(ms))}`;
}

/** "Firefox on Windows" from a user agent, roughly. */
export function describeAgent(agent: string): string {
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'A browser';
  const system = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS' : /Windows/.test(agent) ? 'Windows' : /Mac OS X/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}

function message(err: unknown): string {
  if (err instanceof DaybookUnreachable) return "Can't reach the Daybook server right now.";
  if (err instanceof DaybookError) return err.code === 'locked' ? 'Too many failed attempts. Try again later.' : err.message;
  return 'Something went wrong. Try again.';
}

export async function signOutHere(): Promise<void> {
  // Changes that haven't reached the server would be lost with this browser's copy.
  const unsent = outboxEntries().length;
  if (unsent) {
    const ok = await useUi.getState().confirm({
      title: 'Sign out with unsynced changes?',
      message: `${unsent === 1 ? '1 change hasn’t' : `${unsent} changes haven’t`} reached Fastmail yet. Signing out removes ${unsent === 1 ? 'it' : 'them'} from this browser for good.`,
      confirmLabel: 'Sign out anyway',
      danger: true,
    });
    if (!ok) return;
  }
  // This browser forgets everything either way. The cookie is the server's to take back: when it
  // could not be reached, the next start signs out there before anything else (Gate.tsx).
  const signedOut = await daybookApi.logout().then(
    () => true,
    (err) => err instanceof DaybookError && err.status === 401,
  );
  stopKeeping();
  const wiped = wipeLocalData();
  // Right after the storage was cleared, not once the databases are gone: the tab may be closed before that.
  if (!signedOut) setSignOutPending(true);
  await wiped;
  window.location.reload();
}

export function DaybookSettings() {
  if (!daybookMode().enabled) return null;
  return <DaybookPanel />;
}

function DaybookPanel() {
  const dateTime = useDateTime();
  const marker = readMarker();
  const trusted = marker?.trusted === true;
  const [sessions, setSessions] = useState<SessionEntry[] | null>(null);
  const [fastmail, setFastmail] = useState<FastmailStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const load = useCallback(async () => {
    setError('');
    try {
      const [list, status] = await Promise.all([daybookApi.sessions(), daybookApi.fastmail()]);
      setSessions(list.sessions.sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeen - a.lastSeen));
      setFastmail(status);
    } catch (err) {
      setError(message(err));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const revoke = async (id: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await daybookApi.revokeSession(id);
      await load();
    } catch (err) {
      setError(message(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const revokeOthers = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const ok = await useUi.getState().confirm({
        title: 'Sign out everywhere else?',
        message: 'Every other browser will need to sign in again.',
        confirmLabel: 'Sign out',
        danger: true,
      });
      if (!ok) return;
      setBusy(true);
      await daybookApi.revokeOthers();
      await load();
    } catch (err) {
      setError(message(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <section aria-labelledby="daybook-signin-heading">
        <GroupHeading id="daybook-signin-heading" major first>
          Daybook sign-in
        </GroupHeading>
        <div className="border-border-weak flex flex-wrap items-center gap-3 rounded-2xl border p-4 sm:px-5">
          <ShieldCheck size={20} className="text-text-weak shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Signed in{marker?.username ? ` as ${marker.username}` : ''}</p>
            <p className="text-text-weak text-[0.8125rem]">
              {trusted
                ? `This device · stays signed in while you use it${marker ? ` (now until ${dateTime(marker.expires)})` : ''}`
                : `Not my device · nothing is saved here; ends ${marker ? dateTime(marker.expires) : 'soon'} or when you close the browser`}
              {daybookMode().offline ? ' · offline, using this device’s copy' : ''}
            </p>
          </div>
          <Button size="sm" variant="outline" icon={<LogOut size={14} />} onClick={() => void signOutHere()}>
            Sign out
          </Button>
        </div>
        <p className="text-text-weak mt-2 text-[0.8125rem]">Signing out removes everything Daybook keeps in this browser. Your calendar stays safe in Fastmail.</p>
      </section>

      {error && (
        <Alert tone="warning" className="mt-4" actions={<Button size="sm" variant="outline" icon={<RefreshCw size={14} />} onClick={() => void load()}>Try again</Button>}>
          {error}
        </Alert>
      )}

      <section aria-labelledby="daybook-sessions-heading">
        <GroupHeading
          id="daybook-sessions-heading"
          action={
            trusted && sessions && sessions.length > 1 ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void revokeOthers()}>
                Sign out everywhere else
              </Button>
            ) : undefined
          }
        >
          Signed-in browsers
        </GroupHeading>
        {sessions ? (
          <ul className="border-border-weak divide-border-weak divide-y rounded-2xl border">
            {sessions.map((s) => (
              <li key={s.id} className="flex items-center gap-3 p-4 sm:px-5">
                <MonitorSmartphone size={18} className="text-text-weak shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {describeAgent(s.agent)}
                    {s.current && <span className="text-text-weak font-normal"> · this browser</span>}
                  </p>
                  <p className="text-text-weak text-[0.8125rem]">
                    {s.trusted ? 'Trusted' : 'Not my device'} · last used {dateTime(s.lastSeen)}
                  </p>
                </div>
                {!s.current && trusted && (
                  <Button size="sm" variant="ghost" aria-label={`Sign out ${describeAgent(s.agent)}`} disabled={busy} onClick={() => void revoke(s.id)}>
                    Sign out
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          !error && <p className="text-text-weak text-[0.8125rem]">Loading…</p>
        )}
      </section>

      <FastmailConnection status={fastmail} trusted={trusted} onChanged={load} />
    </>
  );
}

function FastmailConnection({ status, trusted, onChanged }: { status: FastmailStatus | null; trusted: boolean; onChanged: () => Promise<void> }) {
  const dateTime = useDateTime();
  const ids = { user: useId(), app: useId(), password: useId(), code: useId() };
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  useEffect(() => {
    if (status?.username && !username) setUsername(status.username);
  }, [status?.username]);

  const source =
    status?.source === 'settings'
      ? `Set here on ${status.setAt ? dateTime(status.setAt) : 'an earlier day'}`
      : status?.source === 'environment'
        ? 'From the server’s environment'
        : 'Not set yet';

  const reset = () => {
    setAppPassword('');
    setPassword('');
    setCode('');
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current || !username.trim() || !appPassword.trim() || !password || !code) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setDone('');
    try {
      await daybookApi.setFastmail({ username: username.trim(), appPassword: appPassword.trim(), password, code });
      reset();
      setOpen(false);
      setDone('Saved. Fastmail accepted the new app password; you can delete the old one in Fastmail now.');
      noteManagedLoginChanged();
      // Saved on the server either way: the calendars follow once Fastmail can be reached.
      if (!managedAccount()) {
        try {
          await ensureManagedAccount();
        } catch {
          setDone('Saved. Daybook could not reach Fastmail just now; your calendars appear once it can.');
        }
      }
      await onChanged();
    } catch (err) {
      setError(message(err));
      setCode('');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const switchToServerSetting = async () => {
    if (busyRef.current || !password || !code) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setDone('');
    try {
      await daybookApi.clearFastmail({ password, code });
      reset();
      setOpen(false);
      setDone('Removed. Daybook uses the app password from the server’s settings again.');
      noteManagedLoginChanged();
      await onChanged();
    } catch (err) {
      setError(message(err));
      setCode('');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="daybook-fastmail-heading">
      <GroupHeading id="daybook-fastmail-heading">Fastmail connection</GroupHeading>
      <div className="border-border-weak rounded-2xl border p-4 sm:px-5">
        <p className="font-medium">{status?.username ?? 'No Fastmail login'}</p>
        <p className="text-text-weak text-[0.8125rem]">
          App password: {source}. It stays on the server; this browser never sees it.
        </p>
        {done && <p className="mt-2 text-[0.8125rem]">{done}</p>}
        {!trusted ? (
          <p className="text-text-weak mt-3 text-[0.8125rem]">You can change it only on your own device.</p>
        ) : !open ? (
          <Button size="sm" variant="outline" className="mt-3" onClick={() => setOpen(true)}>
            Change app password
          </Button>
        ) : (
          <form className="mt-4" onSubmit={save} noValidate>
            <p className="text-text-weak mb-4 text-[0.8125rem]">
              Create a new app password in Fastmail (Settings → Privacy &amp; Security → App passwords) with access to calendars and contacts. Daybook tests it before saving.
            </p>
            <div className="mb-4">
              <label htmlFor={ids.user} className="mb-1.5 block text-[0.8125rem] font-semibold">Fastmail login</label>
              <input id={ids.user} className="field w-full" autoComplete="off" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
            </div>
            <div className="mb-4">
              <label htmlFor={ids.app} className="mb-1.5 block text-[0.8125rem] font-semibold">New app password</label>
              <input id={ids.app} className="field w-full" type="password" autoComplete="new-password" value={appPassword} onChange={(e) => setAppPassword(e.target.value)} />
            </div>
            <p className="mb-3 text-[0.8125rem] font-semibold">Confirm it’s you</p>
            <div className="mb-4 grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={ids.password} className="mb-1.5 block text-[0.8125rem]">Daybook password</label>
                <input id={ids.password} className="field w-full" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              <div>
                <label htmlFor={ids.code} className="mb-1.5 block text-[0.8125rem]">Authenticator code</label>
                <input id={ids.code} className="field w-full tracking-widest" autoComplete="one-time-code" inputMode="text" value={code} onChange={(e) => setCode(e.target.value)} />
              </div>
            </div>
            {error && (
              <p role="alert" className="text-danger mb-3 text-[0.8125rem]">
                {error}
              </p>
            )}
            {(!username.trim() || !appPassword.trim() || !password || !code) && <p className="text-text-weak mb-3 text-xs">Fill in all four fields to test and save.</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" variant="primary" loading={busy} disabled={!username.trim() || !appPassword.trim() || !password || !code}>
                Test and save
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { reset(); setError(''); setOpen(false); }}>
                Cancel
              </Button>
              {status?.source === 'settings' && status.environment && (
                <Button type="button" size="sm" variant="ghost" disabled={busy || !password || !code} onClick={() => void switchToServerSetting()}>
                  Use the server’s setting instead
                </Button>
              )}
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
