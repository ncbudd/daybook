// Daybook: what this browser may keep.
//
// On a trusted device the app keeps calendars as upstream does (localStorage
// and IndexedDB), so it works offline. Signed in with "not my device", nothing
// is written to disk: settings and accounts go to sessionStorage, which the
// browser drops with the tab, and calendar data stays in memory. Signing out,
// or learning that the session was ended elsewhere, wipes everything the app
// kept in this browser.
//
// The mode is read once when the page loads; changing it reloads the page, so
// every store opens its storage in the right mode.

const EPHEMERAL_KEY = 'daybook.ephemeral';
const MARKER_KEY = 'daybook.session';

function safeSession(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function safeLocal(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readEphemeral(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return safeSession()?.getItem(EPHEMERAL_KEY) === '1';
  } catch {
    return false;
  }
}

const ephemeralAtLoad = readEphemeral();

/** True when signed in with "not my device": nothing of the calendar may be written to disk. */
export function isEphemeral(): boolean {
  return ephemeralAtLoad;
}

/** Where the stores keep settings and accounts: sessionStorage on a device that isn't mine, localStorage otherwise. */
export function deviceStorage(): Storage {
  if (ephemeralAtLoad) {
    const session = safeSession();
    if (session) return session;
  }
  return window.localStorage;
}

/** What the browser remembers of a sign-in, to start offline on a trusted device. Never the session token. */
export interface SessionMarker {
  username: string;
  trusted: boolean;
  expires: number;
  sessionId: string;
  /** When the server last confirmed the session (a sign-in, or a start that reached it). */
  verifiedAt?: number;
  /** The server said the session is no more (it ended, or was signed out from elsewhere): no start without signing in. */
  revoked?: boolean;
}

/** How long after the server last confirmed its session a trusted device may start on its own copy. */
export const OFFLINE_START_MS = 7 * 86400000;

/**
 * Whether a device that cannot reach the server may start with what it
 * kept: trusted, its session not ended or refused by the server, and
 * confirmed by the server within OFFLINE_START_MS. A lost device opened
 * offline shows the calendar for that long at most, not until its session
 * would have expired (up to 30 days). A marker from before `verifiedAt` was
 * kept counts until its expiry, once: the next start that reaches the server
 * writes it.
 */
export function mayStartOffline(marker: SessionMarker | null, now = Date.now()): boolean {
  if (!marker?.trusted || marker.revoked || marker.expires <= now) return false;
  return marker.verifiedAt === undefined || now - marker.verifiedAt < OFFLINE_START_MS;
}

export function readMarker(): SessionMarker | null {
  const raw = (ephemeralAtLoad ? safeSession() : safeLocal())?.getItem(MARKER_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as SessionMarker;
    return typeof value?.expires === 'number' && typeof value.sessionId === 'string' ? value : null;
  } catch {
    return null;
  }
}

/** Remembers the sign-in and, for "not my device", switches this tab to keeping nothing on disk. */
export function writeMarker(marker: SessionMarker): void {
  const text = JSON.stringify(marker);
  if (marker.trusted) {
    safeSession()?.removeItem(EPHEMERAL_KEY);
    try {
      safeLocal()?.setItem(MARKER_KEY, text);
    } catch {
      // Storage is full: the app opens all the same. The marker from before stays, unless this one was to end it.
      if (marker.revoked) safeLocal()?.removeItem(MARKER_KEY);
    }
  } else {
    safeSession()?.setItem(EPHEMERAL_KEY, '1');
    safeSession()?.setItem(MARKER_KEY, text);
  }
}

const SIGN_OUT_PENDING_KEY = 'daybook.signout-pending';

/**
 * A sign-out the server has not heard of: the browser still holds the session's cookie, which no
 * script can remove. Kept in localStorage in either mode, since the cookie can outlive the tab.
 */
export function signOutPending(): boolean {
  return safeLocal()?.getItem(SIGN_OUT_PENDING_KEY) === '1';
}

export function setSignOutPending(pending: boolean): void {
  try {
    if (pending) safeLocal()?.setItem(SIGN_OUT_PENDING_KEY, '1');
    else safeLocal()?.removeItem(SIGN_OUT_PENDING_KEY);
  } catch {
    /* storage is full or blocked */
  }
}

/** Whether the page was loaded in the mode this marker needs (else it has to reload). */
export function modeMatches(marker: SessionMarker): boolean {
  return marker.trusted !== ephemeralAtLoad;
}

/** IndexedDB databases the app opens (lib/storage.ts, lib/secretBox.ts). */
const APP_DATABASES = ['calendar', 'calendar-secrets'];

let signedOutHere = false;

/** True once this page signed out: what still runs in it (a sync on its way) keeps nothing any more, until the page is loaded again. */
export function isSignedOutHere(): boolean {
  return signedOutHere;
}

/** From now on this page keeps nothing (see isSignedOutHere). The page has to be loaded again afterwards. */
export function stopKeeping(): void {
  signedOutHere = true;
}

const wipeHooks = new Set<() => Promise<void> | void>();

/**
 * Registers cleanup to run before `wipeLocalData()` deletes IndexedDB
 * databases (e.g. closing live connections and clearing in-memory caches).
 */
export function registerWipeHook(fn: () => Promise<void> | void): void {
  wipeHooks.add(fn);
}

/**
 * Removes everything the app kept in this browser: settings, accounts,
 * calendar data, keys, task reminders on screen. The app shell the service worker cached stays; it holds
 * no data. Never rejects.
 */
export async function wipeLocalData(): Promise<void> {
  try {
    safeLocal()?.clear();
  } catch {
    /* nothing to clear */
  }
  try {
    safeSession()?.clear();
  } catch {
    /* nothing to clear */
  }
  await Promise.allSettled(
    [...wipeHooks].map(async (fn) => {
      await fn();
    }),
  );
  // A Done the service worker kept for the app (public/sw.js) names a task of the account that goes.
  if (typeof caches !== 'undefined') await caches.delete('daybook-pending-done').catch(() => false);
  // So does a task reminder the worker shows: it stays on screen until somebody closes it.
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    for (const note of (await reg?.getNotifications()) ?? []) note.close();
  } catch {
    /* no service worker, or none that shows anything */
  }
  if (typeof indexedDB === 'undefined') return;
  let names = APP_DATABASES;
  try {
    const listed = await indexedDB.databases?.();
    if (listed) names = [...new Set([...names, ...listed.map((d) => d.name).filter((n): n is string => !!n)])];
  } catch {
    /* older browsers cannot list them */
  }
  await Promise.all(
    names.map(
      (name) =>
        new Promise<void>((resolve) => {
          try {
            const req = indexedDB.deleteDatabase(name);
            req.onsuccess = req.onerror = req.onblocked = () => resolve();
          } catch {
            resolve();
          }
        }),
    ),
  );
}
