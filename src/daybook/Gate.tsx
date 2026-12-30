// Daybook: the sign-in that runs before the app loads (see main.tsx).
//
// It asks the server whether this browser is signed in. Signed in: the app
// starts. Not signed in: the sign-in screen. Server out of reach: a trusted
// device starts with what it has (the app works offline); anywhere else it
// says so and offers to try again. A server without Daybook (the dev server,
// the Android app) leaves everything as upstream has it.
import { StrictMode, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import { CloudOff, KeyRound, RotateCw, ServerCog } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Controls';
import { applyTheme, DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME, themeById } from '@/theme/themes';
import { daybookApi, DaybookError, DaybookUnreachable, type SessionInfo } from './api';
import { mayStartOffline, modeMatches, readMarker, setSignOutPending, signOutPending, wipeLocalData, writeMarker, type SessionMarker } from './device';
import { setStartNotice } from './mode';

export interface GateResult {
  /** The server has Daybook's sign-in: the app runs as Daybook. */
  enabled: boolean;
  /** Started without the server, on a trusted device's own copy. */
  offline: boolean;
}

/** The light and dark theme this browser's Settings chose, if it has kept any (the app's settings are not loaded yet). */
function storedThemes(): { light?: string; dark?: string } {
  try {
    const state = (JSON.parse(localStorage.getItem('calendar.settings') ?? 'null') as { state?: { lightTheme?: unknown; darkTheme?: unknown } } | null)?.state;
    return {
      light: typeof state?.lightTheme === 'string' ? state.lightTheme : undefined,
      dark: typeof state?.darkTheme === 'string' ? state.darkTheme : undefined,
    };
  } catch {
    return {};
  }
}

function useDefaultTheme() {
  useEffect(() => {
    const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const stored = storedThemes();
    applyTheme(themeById((dark ? stored.dark : stored.light) ?? (dark ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME)));
  }, []);
}

function Frame({ children }: { children: React.ReactNode }) {
  useDefaultTheme();
  return (
    // It scrolls on its own, as the body does not.
    <div className="bg-frame text-frame-text pt-safe status-bar-cover flex h-full overflow-y-auto p-4">
      <main className="bg-bg text-text border-border-weak m-auto w-full max-w-sm rounded-xl border p-6 shadow-sm">{children}</main>
    </div>
  );
}

function Brand({ subtitle }: { subtitle: string }) {
  return (
    <header className="mb-5">
      <h1 className="text-2xl font-bold tracking-tight">Daybook</h1>
      <p className="text-text-weak mt-1 text-sm">{subtitle}</p>
    </header>
  );
}

function formatWait(seconds: number): string {
  if (seconds < 90) return `${seconds} seconds`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} minutes`;
  return `${Math.round(minutes / 60)} hours`;
}

export function LoginScreen({ onSignedIn, notice }: { onSignedIn: (marker: SessionMarker) => void; notice?: string }) {
  const ids = { user: useId(), password: useId(), code: useId() };
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const codeRef = useRef<HTMLInputElement>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    if (!username.trim() || !password || !code.trim()) {
      setError('Enter your user name, password and code.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await daybookApi.login({ username, password, code, trusted: !shared });
      if (result.recoveryCodesLeft !== undefined) {
        // Shown as a notice once the app is up (DaybookStatus).
        setStartNotice(`Signed in with a recovery code: ${result.recoveryCodesLeft} left. Make new ones on the server (recovery-codes) when you run low.`);
      }
      onSignedIn({ username: username.trim(), trusted: result.trusted, expires: result.expires, sessionId: result.sessionId });
    } catch (err) {
      if (err instanceof DaybookError && err.code === 'locked') {
        setError(`Too many failed sign-ins. Try again in ${formatWait(err.retryAfterSeconds ?? 900)}.`);
      } else if (err instanceof DaybookError) {
        setError(err.message);
        if (err.code === 'credentials') {
          setCode('');
          codeRef.current?.focus();
        }
      } else if (err instanceof DaybookUnreachable) {
        setError("Can't reach the Daybook server. Check your connection and try again.");
      } else {
        setError('Something went wrong. Try again.');
      }
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Frame>
      <Brand subtitle="Sign in to your calendar" />
      {notice && <p className="bg-bg-weak mb-4 rounded-lg p-3 text-sm">{notice}</p>}
      <form onSubmit={submit} noValidate>
        <div className="mb-4">
          <label htmlFor={ids.user} className="mb-1.5 block text-[0.8125rem] font-semibold">
            User name
          </label>
          <input id={ids.user} className="field w-full" autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required />
        </div>
        <div className="mb-4">
          <label htmlFor={ids.password} className="mb-1.5 block text-[0.8125rem] font-semibold">
            Password
          </label>
          <input id={ids.password} className="field w-full" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        <div className="mb-4">
          <label htmlFor={ids.code} className="mb-1.5 block text-[0.8125rem] font-semibold">
            Code from your authenticator app
          </label>
          <input
            id={ids.code}
            ref={codeRef}
            className="field w-full tracking-widest"
            autoComplete="one-time-code"
            inputMode="text"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="123 456"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
          />
          <p className="text-text-weak mt-1 text-xs">Lost your phone? Type one of your recovery codes instead.</p>
        </div>
        <div className="mb-5">
          <Checkbox checked={shared} onChange={setShared}>
            <span className="text-sm">Not my device</span>
          </Checkbox>
          <p className="text-text-weak mt-1 pl-7 text-xs">
            {shared ? 'Nothing is saved in this browser, and you’re signed out after 2 hours or when you close it.' : 'Stay signed in for 30 days, and keep a copy here so Daybook works offline.'}
          </p>
        </div>
        {error && (
          <p role="alert" className="text-danger mb-4 text-sm">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" className="w-full" loading={busy} icon={<KeyRound size={16} />}>
          Sign in
        </Button>
      </form>
    </Frame>
  );
}

function MessageScreen({ icon, title, text, onRetry }: { icon: React.ReactNode; title: string; text: string; onRetry: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Frame>
      <Brand subtitle={title} />
      <div className="text-text-weak mb-4 flex gap-3 text-sm">
        <span className="shrink-0">{icon}</span>
        <p>{text}</p>
      </div>
      <Button
        variant="outline"
        className="w-full"
        loading={busy}
        icon={<RotateCw size={16} />}
        onClick={() => {
          setBusy(true);
          onRetry();
        }}
      >
        Try again
      </Button>
    </Frame>
  );
}

/**
 * Settles who is signed in before the app loads. Resolves when the app may
 * start; reloads the page when the sign-in needs the other storage mode.
 */
export async function runDaybookGate(container: HTMLElement): Promise<GateResult> {
  if (Capacitor.isNativePlatform()) return { enabled: false, offline: false };
  let root: Root | null = null;
  const show = (node: React.ReactNode) => {
    root ??= createRoot(container);
    root.render(<StrictMode>{node}</StrictMode>);
  };
  const done = (result: GateResult) => {
    root?.unmount();
    return result;
  };
  const waitFor = <T,>(render: (resolve: (value: T) => void) => React.ReactNode) => new Promise<T>((resolve) => show(render(resolve)));

  // Each failed attempt renders a fresh MessageScreen (new key) so its busy
  // spinner does not stay on from the previous attempt.
  let attempt = 0;
  for (;;) {
    let info: SessionInfo;
    try {
      // Signed out here while the server was out of reach: it hears that first, so the old cookie opens nothing.
      if (signOutPending()) {
        await daybookApi.logout();
        setSignOutPending(false);
      }
      info = await daybookApi.session();
    } catch (err) {
      if (err instanceof DaybookError && err.code === 'not-daybook') return done({ enabled: false, offline: false });
      const marker = readMarker();
      // A trusted device has its own copy and the app works offline, for a
      // while after the server last confirmed its session (audit SEC-6).
      if (mayStartOffline(marker)) return done({ enabled: true, offline: true });
      await waitFor<void>((retry) => (
        <MessageScreen
          key={`unreach-${attempt++}`}
          icon={<CloudOff size={20} />}
          title="Can't reach the server"
          text="Daybook couldn't reach its server, so it can't sign you in right now. Check your connection, or try again in a minute if the server is restarting."
          onRetry={() => retry()}
        />
      ));
      continue;
    }

    if (!info.setup) {
      await waitFor<void>((retry) => (
        <MessageScreen
          key={`setup-${attempt++}`}
          icon={<ServerCog size={20} />}
          title="Not set up yet"
          text="Create your sign-in first: open the Daybook container's console on the server and run: node server/daybook/cli.mjs setup"
          onRetry={() => retry()}
        />
      ));
      continue;
    }

    if (info.authenticated && info.sessionId && info.expires) {
      const marker: SessionMarker = { username: info.username ?? '', trusted: info.trusted === true, expires: info.expires, sessionId: info.sessionId, verifiedAt: Date.now() };
      writeMarker(marker);
      if (!modeMatches(marker)) {
        window.location.reload();
        return new Promise(() => {});
      }
      return done({ enabled: true, offline: false });
    }

    // Signed out. A browser that was signed in before had its session end
    // (it expired, or it was signed out from another device): what it kept goes.
    let notice: string | undefined;
    const previous = readMarker();
    if (previous) {
      // Changes made offline and not sent yet are never thrown away: they
      // stay, and go out once signed in again.
      // Loaded here, not with this file: main.tsx may load nothing that reads stored data before the tab is the app's (main.test.ts).
      const { loadQueue } = await import('@/lib/storage');
      // Unreadable is not empty: it may hold such changes.
      const unsent = await loadQueue();
      if (!unsent || unsent.length) {
        // Kept for the owner to sign in again, but never opened again
        // without signing in, also offline (audit SEC-6).
        writeMarker({ ...previous, revoked: true });
        notice = !unsent
          ? 'Your session ended. Sign in again.'
          : `Your session ended. ${unsent.length === 1 ? '1 change you made is' : `${unsent.length} changes you made are`} kept on this device and will sync after you sign in.`;
      } else {
        await wipeLocalData();
        notice = previous.expires <= Date.now() ? 'Your session ended. Sign in again.' : 'You were signed out, so Daybook removed what it kept in this browser. Sign in again.';
      }
    }
    const marker = await waitFor<SessionMarker>((resolve) => <LoginScreen notice={notice} onSignedIn={resolve} />);
    writeMarker({ ...marker, verifiedAt: Date.now() });
    if (!modeMatches(marker)) {
      window.location.reload();
      return new Promise(() => {});
    }
    return done({ enabled: true, offline: false });
  }
}
