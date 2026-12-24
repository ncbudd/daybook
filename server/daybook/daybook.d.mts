import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DavProxyHandler } from '../davProxy.mjs';

export const API_PREFIX: string;
export const REQUEST_HEADER: string;
export const DEFAULT_DAV_ORIGIN: string;
export const DEFAULT_CARDDAV_ORIGIN: string;

export interface DaybookSession {
  id: string;
  tokenHash: string;
  created: number;
  lastSeen: number;
  expires: number;
  trusted: boolean;
  agent: string;
  address: string;
}

export interface FastmailCredentials {
  username: string;
  password: string;
  setAt: number | null;
  source: 'settings' | 'environment';
}

export interface DaybookOptions {
  dataDir?: string;
  env?: Record<string, string | undefined>;
  now?: () => number;
  davOrigin?: string;
  carddavOrigin?: string;
  feedHosts?: string[];
  trustProxy?: number;
  publicHosts?: string[] | null;
  testCredentials?: (username: string, password: string) => Promise<boolean>;
  secureCookies?: boolean;
  attemptGapMs?: number;
  busyGapMs?: number;
  /** Strangers' sign-ins waiting at once (default 20); addresses that signed in before are never refused for it. */
  maxInLine?: number;
  /** The least time a failed sign-in check takes, from its start (default 1 s), so a right password cannot be told by a slower answer. */
  failedCheckMs?: number;
  placesUrl?: string;
  weatherUrl?: string;
  addressUrl?: string;
  fetchPlaces?: (url: string) => Promise<unknown>;
  tunnelOnly?: boolean;
  trustedProxies?: string;
  /** Overrides CALENDAR_CLIENT_IP_HEADER (e.g. cf-connecting-ip). */
  clientIpHeader?: string;
  /** Overrides DAYBOOK_AUTH_INTEGRITY: "required" refuses an auth.json or session without its integrity check. */
  authIntegrity?: string;
  publicUrl?: string;
}

export interface Daybook {
  /** Answers /api/daybook/... requests; resolves to false for every other path. */
  handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** Signed-in sessions only; drops browser credentials, adds the stored Fastmail login for the Fastmail origin only. */
  guardProxy(req: IncomingMessage, res: ServerResponse, proxy: DavProxyHandler): Promise<boolean>;
  authenticate(req: IncomingMessage): Promise<DaybookSession | null>;
  fastmailCredentials(): Promise<FastmailCredentials | null>;
  /** With DAYBOOK_TUNNEL_ONLY: sends a request that did not come through the reverse proxy to the public address. True when handled. */
  redirectDirect(req: IncomingMessage, res: ServerResponse): boolean;
  /**
   * Settles the sealing key and moves secrets over from secret.key; rejects with a clear message when that cannot be done safely.
   * Then gives auth.json and the sessions of an older version their integrity checks (a refused file is reported per request).
   */
  ready(): Promise<void>;
  davOrigin: string;
  carddavOrigin: string;
}

export function createDaybook(options?: DaybookOptions): Daybook;
export function isSessionActive(
  session: { expires?: number; created?: number } | null | undefined,
  auth: { revokedBefore?: number } | null | undefined,
  nowMs: number,
  maxSessionMs: number,
): boolean;
export function testDavCredentials(origin: string, username: string, password: string, options?: { timeoutMs?: number }): Promise<boolean>;

export interface Place {
  name: string;
  address: string;
  label: string;
  lat: number | null;
  lon: number | null;
}
export function placesFrom(answer: unknown): Place[];
/** JSON from a lookup service, at most 1 MiB; refuses redirects. */
export function fetchJsonCapped(url: string): Promise<unknown>;
export function weatherFrom(answer: unknown): { date: string; code: number; hi: number; lo: number }[];
export function censusFrom(answer: unknown): Place[];
export function titleCaseAddress(text: string): string;
export function looksLikeStreetAddress(q: string): boolean;
