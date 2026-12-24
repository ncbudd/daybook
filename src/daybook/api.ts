// Daybook: the server's sign-in API (server/daybook/daybook.mjs).

export const SIGNED_OUT_EVENT = 'daybook:signed-out';

export interface SessionInfo {
  setup: boolean;
  authenticated: boolean;
  username?: string;
  trusted?: boolean;
  expires?: number;
  sessionId?: string;
}

export interface LoginResult {
  ok: true;
  trusted: boolean;
  expires: number;
  sessionId: string;
  recoveryCodesLeft?: number;
}

export interface SessionEntry {
  id: string;
  created: number;
  lastSeen: number;
  expires: number;
  trusted: boolean;
  agent: string;
  current: boolean;
}

export interface FastmailStatus {
  origin: string;
  source: 'settings' | 'environment' | 'none';
  /** Whether the server's settings hold a login to go back to. */
  environment?: boolean;
  username: string | null;
  setAt: number | null;
}

/** A refusal by the server, with its stable `code` and, for lockouts, how long to wait. */
export class DaybookError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;
  constructor(status: number, code: string, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'DaybookError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The server could not be reached at all (offline, Tower down, the tunnel down). */
export class DaybookUnreachable extends Error {
  constructor() {
    super("Can't reach the Daybook server.");
    this.name = 'DaybookUnreachable';
  }
}

async function call<T>(path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['x-daybook-request'] = '1';
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`/api/daybook/${path}`, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(init.timeoutMs ?? 20_000),
    });
  } catch {
    throw new DaybookUnreachable();
  }
  const type = res.headers.get('content-type') ?? '';
  // Anything but the server's own JSON (a reverse proxy's error page, the app
  // shell of a server without Daybook) is no answer from Daybook.
  if (!type.includes('application/json')) {
    if (res.status === 204) return undefined as T;
    if (res.status === 404 || res.ok) throw new DaybookError(404, 'not-daybook', 'This server has no Daybook sign-in.');
    throw new DaybookUnreachable();
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!res.ok) {
    const retry = Number(res.headers.get('retry-after'));
    if (res.status === 401 && body.code === 'signin') window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    throw new DaybookError(res.status, body.code ?? 'error', body.error ?? `The server answered ${res.status}.`, Number.isFinite(retry) && retry > 0 ? retry : undefined);
  }
  return body as T;
}

export const daybookApi = {
  session: (timeoutMs = 8000) => call<SessionInfo>('session', { timeoutMs }),
  // Sign-ins are checked one at a time: while strangers are guessing, a new address can wait more than a minute for its turn.
  login: (input: { username: string; password: string; code: string; trusted: boolean }) => call<LoginResult>('login', { method: 'POST', body: input, timeoutMs: 90_000 }),
  logout: () => call<void>('logout', { method: 'POST' }),
  sessions: () => call<{ sessions: SessionEntry[] }>('sessions'),
  revokeSession: (id: string) => call<void>(`sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  revokeOthers: () => call<void>('sessions/revoke-others', { method: 'POST' }),
  fastmail: () => call<FastmailStatus>('fastmail'),
  setFastmail: (input: { username: string; appPassword: string; password: string; code: string }) =>
    call<{ source: 'settings'; username: string; setAt: number }>('fastmail', { method: 'PUT', body: input, timeoutMs: 40_000 }),
  clearFastmail: (input: { password: string; code: string }) => call<FastmailStatus>('fastmail', { method: 'DELETE', body: input }),
};
