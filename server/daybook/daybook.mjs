// Daybook: sign-in for the web, and the guard in front of the DAV proxy.
//
// One user signs in with a password and a one-time code from an authenticator
// app (or a recovery code). The browser gets an HttpOnly session cookie and
// nothing else. The Fastmail app password stays on this server: the proxy
// guard drops whatever credentials a browser sends and adds the stored ones
// itself, only for requests to the Fastmail CalDAV origin, only for a
// signed-in session.
//
// Configuration (environment variables; a blank one counts as not set):
//
//   DAYBOOK_DATA_DIR               Folder for auth, sessions and the sealed
//                                  Fastmail password. Default /data.
//   DAYBOOK_DAV_ORIGIN             The CalDAV origin the stored password is for.
//                                  Default https://caldav.fastmail.com.
//   DAYBOOK_CARDDAV_ORIGIN         The CardDAV origin the same login is for (the
//                                  contacts that suggest people and places).
//                                  Default https://carddav.fastmail.com.
//   DAYBOOK_FASTMAIL_USERNAME      The Fastmail login (e.g. you@example.com) and
//   DAYBOOK_FASTMAIL_APP_PASSWORD  an app password with calendar + contacts
//                                  access. Used until one is set from the
//                                  settings page, which then takes priority.
//   DAYBOOK_FASTMAIL_APP_PASSWORD_FILE
//                                  Path of a file holding that app password (a
//                                  Docker secret), so it is not in the container's
//                                  environment; used when the variable above is
//                                  not set. A set file that cannot be read stops
//                                  the start.
//   DAYBOOK_ENCRYPTION_KEY         32-byte key (64 hex or base64) that seals the
//                                  settings-page password and the authenticator
//                                  secret. Best kept outside the data folder.
//   DAYBOOK_ENCRYPTION_KEY_FILE    Path of a file holding that key (a Docker
//                                  secret, a separate mount); used when the
//                                  variable above is not set. With neither: the
//                                  legacy secret.key in the data folder, made on
//                                  first start. A key from the variable or file
//                                  takes over from secret.key at the next start.
//   DAYBOOK_AUTH_INTEGRITY         auth.json and each saved session carry an
//                                  integrity check keyed from that key, so the
//                                  data folder cannot be edited into a login.
//                                  Files from Daybook 1.0.28 or older have none
//                                  and get it at the first start; "required"
//                                  refuses them instead (cli.mjs migrate adds it).
//   DAYBOOK_FEED_HOSTS             Extra hosts the proxy may fetch calendar
//                                  feeds from, without any credentials (comma
//                                  separated). Default: none; Fastmail only.
//   DAYBOOK_TUNNEL_ONLY            "true": only the reverse proxy (the
//                                  addresses in CALENDAR_TRUSTED_PROXIES) is
//                                  answered. A device that opens the port
//                                  directly (http:// on the LAN) is sent to
//                                  VITE_APP_URL, so the LAN gets the same HTTPS,
//                                  cookie and lockout as the internet.
//   DAYBOOK_COOKIE_SECURE          "true" (default): the cookie is __Host-
//                                  prefixed and sent over HTTPS only. "auto":
//                                  that for requests that came over HTTPS (a
//                                  TLS socket, or X-Forwarded-Proto: https from
//                                  a trusted reverse proxy such as cloudflared),
//                                  a plain cookie for http:// on the LAN.
//                                  "false": always the plain cookie.
//   DAYBOOK_PLACES_URL             Address search the Where field asks through
//                                  this server (Photon, OpenStreetMap), so the
//                                  search service sees the server, not the
//                                  browser. Default https://photon.komoot.io/api/;
//                                  "off" switches it off.
//   DAYBOOK_WEATHER_URL            The forecast the day headings ask for through this
//                                  server (Open-Meteo, no key). Only coordinates
//                                  rounded to two decimals are sent. Default
//                                  https://api.open-meteo.com/v1/forecast; "off"
//                                  switches the weather off.
//   DAYBOOK_TRUSTED_DAYS           Lifetime of a trusted session, renewed while
//                                  used. Default 30.
//   DAYBOOK_SESSION_MAX_DAYS       Longest any session lasts from its sign-in,
//                                  however often it is used; then the password
//                                  and code are asked for again. Default 90.
//   DAYBOOK_UNTRUSTED_HOURS        Lifetime of a "not my device" session, never
//                                  renewed. Default 2.
//
// Accounts are set up with the command line: `node server/daybook/cli.mjs setup`.
import { readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { clientAddress, clientKey, fromLoopback, fromTrustedProxy, hostAllowed, hostHeaderAllowed, peerList, PROXY_ERROR_HEADER, PROXY_PATH, publicHosts, TARGET_HEADER } from '../davProxy.mjs';
import { authTotpSecret, checkAuthMac, checkSessionMac, normaliseRecoveryCode, open, randomToken, safeEqual, seal, sealAuthSecret, sha256, verifyPassword, verifyTotp, withAuthMac, withSessionMac } from './crypto.mjs';
import { createStore } from './store.mjs';

export const API_PREFIX = '/api/daybook/';
/** Every request that changes something carries this header with the value "1": a page on another site cannot add it. */
export const REQUEST_HEADER = 'x-daybook-request';
export const DEFAULT_DAV_ORIGIN = 'https://caldav.fastmail.com';
export const DEFAULT_CARDDAV_ORIGIN = 'https://carddav.fastmail.com';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
/** A trusted session's last-seen time is written to disk at most this often. */
const RENEW_EVERY_MS = HOUR;
const MAX_SESSIONS = 50;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_FETCH_BYTES = 1024 * 1024;
/** Failed sign-ins from one address before it is locked out, within the window. */
const FAILURES_BEFORE_LOCK = 5;
const FAILURE_WINDOW_MS = 15 * MINUTE;
/** First lockout; each further one doubles, up to a day. */
const FIRST_LOCK_MS = 15 * MINUTE;
const MAX_LOCK_MS = DAY;
/** Sign-in attempts are checked one at a time, this far apart; slower while many fail. */
const ATTEMPT_GAP_MS = 250;
const BUSY_ATTEMPT_GAP_MS = 3000;
const BUSY_FAILURES_PER_HOUR = 20;
/**
 * Wrong one-time or recovery codes typed with the RIGHT user name and password,
 * from any address, before codes are locked for the account. Each further one
 * doubles the lock (from FIRST_LOCK_MS up to MAX_LOCK_MS); a day without one,
 * or a sign-in that works, starts the count again. A wrong password never
 * counts, so nobody without the password can lock the owner out.
 */
const CODE_FAILURES_BEFORE_LOCK = 5;
/** Addresses that signed in before keep a lane of their own in the sign-in line. */
const KNOWN_KEYS = 10;
/** Sign-ins from strangers waiting at once; each address (IPv6: each /48) may have one. */
const MAX_IN_LINE = 20;
/**
 * A failed check takes at least this long (real time, from its start), so a
 * wrong code with the right password (which writes the account's code count)
 * answers no later than a wrong password (which writes nothing). Long enough
 * for that write on a slow disk: it is flushed before the answer (store.mjs).
 */
const FAILED_CHECK_MS = 1000;

const envFlag = (env, name, fallback) => {
  const value = (env[name] ?? '').trim();
  if (!value) return fallback;
  return /^(1|true|yes|on)$/i.test(value);
};
const envNumber = (env, name, fallback) => {
  const value = Number((env[name] ?? '').trim());
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
/** The value as it is set; one that is missing or blank (an empty line in .env) means `fallback`. */
const envText = (env, name, fallback) => ((env[name] ?? '').trim() ? env[name] : fallback);
const envList = (env, name) =>
  (env[name] ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

class HttpError extends Error {
  constructor(status, code, message, retryAfterMs) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

function sendJson(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
  res.setHeader('cross-origin-resource-policy', 'same-origin');
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

function sendError(res, err, extra = {}) {
  const headers = { ...extra };
  if (err.retryAfterMs !== undefined) headers['retry-after'] = String(Math.max(1, Math.ceil(err.retryAfterMs / 1000)));
  sendJson(res, err.status, { error: err.message, code: err.code }, headers);
}

function validateHttpsOrOff(value, name) {
  if (!value || /^off$/i.test(value)) return value;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be "off" or an https:// address`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`${name} must be "off" or an https:// address`);
  return value;
}

/** JSON from one of the configured lookup services. Redirects are refused: one could point into the server's own network. */
export async function fetchJsonCapped(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'Daybook (self-hosted calendar)' }, redirect: 'error', signal: AbortSignal.timeout(6000) });
  if (!r.ok) {
    await r.body?.cancel().catch(() => {});
    throw new Error(`Search answered ${r.status}`);
  }
  const declared = Number(r.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_FETCH_BYTES) {
    await r.body?.cancel().catch(() => {});
    throw new Error('Search response too large');
  }
  if (!r.body) return {};
  const chunks = [];
  let size = 0;
  for await (const chunk of r.body) {
    size += chunk.byteLength;
    if (size > MAX_FETCH_BYTES) throw new Error('Search response too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function parseCookies(header) {
  const out = Object.create(null);
  if (typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 1) continue;
    const name = part.slice(0, at).trim();
    if (!(name in out)) out[name] = part.slice(at + 1).trim();
  }
  return out;
}

/** Browsers mark requests other sites make with Sec-Fetch-Site or an Origin of another host. */
function isCrossSite(req, trustForwardedHost = false) {
  const site = req.headers['sec-fetch-site'];
  if (typeof site === 'string') return site !== 'same-origin' && site !== 'none';
  const origin = req.headers.origin;
  if (typeof origin !== 'string') return false;
  let originHost;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return true;
  }
  const hosts = [req.headers.host, ...(trustForwardedHost ? [req.headers['x-forwarded-host']] : [])].filter((h) => typeof h === 'string');
  return !hosts.some((h) => h.toLowerCase() === originHost);
}

async function readJsonBody(req) {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new HttpError(415, 'content-type', 'Send JSON');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'too-large', 'Request body too large');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new HttpError(400, 'bad-json', 'The request body is not a JSON object');
  }
}

/** Refuses fields that are not text: an object here would fail deep inside the sign-in check, past its failure count. */
function requireText(body, ...names) {
  for (const name of names) {
    if (body[name] !== undefined && body[name] !== null && typeof body[name] !== 'string') throw new HttpError(400, 'bad-field', `"${name}" must be text`);
  }
}

/**
 * Photon's GeoJSON as short records: a name (a shop, a park) and the address
 * a map app can drive to. Anything malformed is left out.
 */
export function placesFrom(answer) {
  const features = Array.isArray(answer?.features) ? answer.features.slice(0, 8) : [];
  const out = [];
  for (const f of features) {
    const p = f?.properties ?? {};
    const str = (v) => (typeof v === 'string' ? v.slice(0, 120) : '');
    const street = [str(p.housenumber), str(p.street)].filter(Boolean).join(' ');
    const town = str(p.city) || str(p.town) || str(p.village) || str(p.district);
    const region = [str(p.state), str(p.postcode)].filter(Boolean).join(' ');
    const address = [street, town, region].filter(Boolean).join(', ');
    const name = str(p.name);
    const label = name && name !== street ? (address ? `${name}, ${address}` : name) : address || name;
    if (!label) continue;
    const [lon, lat] = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : [];
    out.push({ name: name && name !== street ? name : '', address, label, lat: Number.isFinite(lat) ? lat : null, lon: Number.isFinite(lon) ? lon : null });
  }
  return out;
}

/** "W MAIN ST" → "W Main St": words in title case, compass points and state codes kept. */
export function titleCaseAddress(text) {
  return String(text)
    .toLowerCase()
    .replace(/\b([a-z])([a-z']*)/g, (_, a, b) => a.toUpperCase() + b)
    .replace(/\b(Ne|Nw|Se|Sw)\b/g, (m) => m.toUpperCase());
}

/**
 * Open-Meteo's daily forecast as short records (temperatures in °C):
 * [{ date: '2026-11-09', code: 3, hi: 15.2, lo: 8.1 }]. Anything malformed is left out.
 */
export function weatherFrom(answer) {
  const daily = answer?.daily;
  const dates = Array.isArray(daily?.time) ? daily.time.slice(0, 40) : [];
  const out = [];
  dates.forEach((date, i) => {
    // Number(null) is 0: only real numbers count.
    const num = (v) => (typeof v === 'number' ? v : NaN);
    const code = num(daily.weather_code?.[i]);
    const hi = num(daily.temperature_2m_max?.[i]);
    const lo = num(daily.temperature_2m_min?.[i]);
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(hi) || !Number.isFinite(lo)) return;
    out.push({ date, code: Number.isInteger(code) && code >= 0 && code <= 99 ? code : -1, hi: Math.round(hi * 10) / 10, lo: Math.round(lo * 10) / 10 });
  });
  return out;
}

/**
 * The US Census geocoder's answer as places: exact street addresses with the
 * house number and ZIP code (OpenStreetMap often has the street only).
 * "123 W MAIN ST, SPRINGFIELD, IL, 62701" → "123 W Main St, Springfield, IL 62701".
 */
export function censusFrom(answer) {
  const matches = Array.isArray(answer?.result?.addressMatches) ? answer.result.addressMatches.slice(0, 4) : [];
  const out = [];
  for (const m of matches) {
    const c = m?.addressComponents ?? {};
    const raw = typeof m?.matchedAddress === 'string' ? m.matchedAddress.slice(0, 200) : '';
    const parts = raw.split(',').map((x) => x.trim()).filter(Boolean);
    if (parts.length < 4) continue;
    const [street, city, state, zip] = parts;
    const address = `${titleCaseAddress(street)}, ${titleCaseAddress(city)}, ${state.toUpperCase()} ${zip}`;
    const lon = Number(m?.coordinates?.x);
    const lat = Number(m?.coordinates?.y);
    out.push({ name: '', address, label: address, lat: Number.isFinite(lat) ? lat : null, lon: Number.isFinite(lon) ? lon : null, exact: true, zip: c.zip ?? zip });
  }
  return out.map(({ zip, ...p }) => p);
}

/** Whether a search looks like a street address with a house number ("123 w main"). */
export function looksLikeStreetAddress(q) {
  return /^\d{1,6}[a-z]?\s+[a-z]/i.test(String(q).trim());
}

/**
 * Checks a Fastmail login with one PROPFIND on the CalDAV root: true when the
 * server takes it, false when it refuses it, an error when it cannot be asked.
 */
export function testDavCredentials(origin, username, password, { timeoutMs = 15_000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL('/dav/', origin);
    const body = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>';
    const req = httpsRequest(
      url,
      {
        method: 'PROPFIND',
        headers: {
          authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
          depth: '0',
          'content-type': 'application/xml; charset=utf-8',
          'content-length': Buffer.byteLength(body),
        },
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        const status = res.statusCode ?? 0;
        if (status === 207 || status === 200) resolve(true);
        else if (status === 401 || status === 403) resolve(false);
        else reject(new Error(`Fastmail answered ${status}`));
      },
    );
    req.on('timeout', () => req.destroy(new Error('Fastmail did not answer in time')));
    req.on('error', reject);
    req.end(body);
  });
}

/** Whether a saved session is still within its expiry, the max lifetime cap, and any auth.json revocation cutoff. */
export function isSessionActive(session, auth, nowMs, maxSessionMs) {
  if (!session) return false;
  const maxEnd = Number.isFinite(session.created) ? session.created + maxSessionMs : Infinity;
  if (!(session.expires > nowMs && maxEnd > nowMs)) return false;
  if (auth?.revokedBefore && !(typeof session.created === 'number' && session.created >= auth.revokedBefore)) return false;
  return true;
}

/**
 * The Daybook part of the server. Options (all optional, for tests): `dataDir`,
 * `env`, `now`, `davOrigin`, `trustProxy`, `publicHosts`, `testCredentials`,
 * `secureCookies`, `attemptGapMs`, `busyGapMs`, `maxInLine`.
 */
export function createDaybook(options = {}) {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const store = createStore(options.dataDir ?? envText(env, 'DAYBOOK_DATA_DIR', '/data'));
  const davOrigin = new URL(options.davOrigin ?? envText(env, 'DAYBOOK_DAV_ORIGIN', DEFAULT_DAV_ORIGIN)).origin;
  if (!davOrigin.startsWith('https://')) throw new Error('DAYBOOK_DAV_ORIGIN must be an https:// address');
  const davHost = new URL(davOrigin).hostname.toLowerCase();
  const carddavOrigin = new URL(options.carddavOrigin ?? envText(env, 'DAYBOOK_CARDDAV_ORIGIN', DEFAULT_CARDDAV_ORIGIN)).origin;
  if (!carddavOrigin.startsWith('https://')) throw new Error('DAYBOOK_CARDDAV_ORIGIN must be an https:// address');
  const carddavHost = new URL(carddavOrigin).hostname.toLowerCase();
  const feedHosts = options.feedHosts ?? envList(env, 'DAYBOOK_FEED_HOSTS');
  const trustProxy = options.trustProxy ?? (envFlag(env, 'CALENDAR_TRUST_PROXY', false) ? 1 : Math.floor(envNumber(env, 'CALENDAR_TRUST_PROXY', 0)));
  const hosts = options.publicHosts !== undefined ? options.publicHosts : publicHosts(env);
  const tunnelOnly = options.tunnelOnly ?? envFlag(env, 'DAYBOOK_TUNNEL_ONLY', false);
  const trustedProxies = options.trustedProxies ?? env.CALENDAR_TRUSTED_PROXIES ?? '';
  peerList(trustedProxies);
  const clientIpHeader = options.clientIpHeader ?? env.CALENDAR_CLIENT_IP_HEADER ?? '';
  /**
   * The address a sign-in counts against (lockout, lanes, known addresses).
   * Stricter than the proxy's: without CALENDAR_TRUSTED_PROXIES a forwarded
   * address counts only from a peer on a private network, so a server whose
   * port is open to the internet cannot be handed somebody else's address.
   */
  const signInAddress = (req) => clientAddress(req, trustProxy, { trustedProxies, header: clientIpHeader, strict: true });
  const publicUrl = (() => {
    try {
      const url = new URL(options.publicUrl ?? env.VITE_APP_URL ?? '');
      return url.protocol === 'https:' ? url.origin : null;
    } catch {
      return null;
    }
  })();
  if (tunnelOnly && (!trustedProxies.trim() || !publicUrl)) throw new Error('DAYBOOK_TUNNEL_ONLY needs CALENDAR_TRUSTED_PROXIES and an https:// VITE_APP_URL');
  const cookieMode = options.secureCookies !== undefined ? (options.secureCookies ? 'true' : 'false') : String(env.DAYBOOK_COOKIE_SECURE ?? 'true').trim().toLowerCase();
  /** Whether this request gets the HTTPS-only cookie. */
  const secureFor = (req) => {
    // X-Forwarded-Proto counts only from a listed reverse proxy (CALENDAR_TRUSTED_PROXIES), as the client address does.
    if (cookieMode === 'auto') return Boolean(req.socket?.encrypted) || (trustProxy > 0 && fromTrustedProxy(req, trustedProxies, true) && String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https');
    return !/^(0|false|no|off)$/.test(cookieMode);
  };
  const cookieNameFor = (req) => (secureFor(req) ? '__Host-daybook' : 'daybook');
  const trustedMs = envNumber(env, 'DAYBOOK_TRUSTED_DAYS', 30) * DAY;
  const untrustedMs = envNumber(env, 'DAYBOOK_UNTRUSTED_HOURS', 2) * HOUR;
  const maxSessionMs = envNumber(env, 'DAYBOOK_SESSION_MAX_DAYS', 90) * DAY;
  /** When a session ends at the latest, counted from its sign-in. */
  const endOf = (session) => (Number.isFinite(session.created) ? session.created + maxSessionMs : Infinity);
  const sessionActive = (session, auth, t = now()) => isSessionActive(session, auth, t, maxSessionMs);
  const testCredentials = options.testCredentials ?? ((username, password) => testDavCredentials(davOrigin, username, password));
  const attemptGapMs = options.attemptGapMs ?? ATTEMPT_GAP_MS;
  const placesUrl = validateHttpsOrOff((options.placesUrl ?? envText(env, 'DAYBOOK_PLACES_URL', 'https://photon.komoot.io/api/')).trim(), 'DAYBOOK_PLACES_URL');
  const addressUrl = validateHttpsOrOff((options.addressUrl ?? envText(env, 'DAYBOOK_ADDRESS_URL', 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress')).trim(), 'DAYBOOK_ADDRESS_URL');
  const fetchPlaces = options.fetchPlaces ?? fetchJsonCapped;
  const weatherUrl = validateHttpsOrOff((options.weatherUrl ?? envText(env, 'DAYBOOK_WEATHER_URL', 'https://api.open-meteo.com/v1/forecast')).trim(), 'DAYBOOK_WEATHER_URL');
  /** Forecasts by rounded position, kept 3 hours. */
  const weatherCache = new Map();
  /** Forecast requests per session per minute. */
  const weatherBudget = new Map();
  /** Recent searches: the same few letters typed again cost nothing. */
  const placeCache = new Map();
  /** Searches per session per minute: a person types, a script hammers. */
  const placeBudget = new Map();
  const busyGapMs = options.busyGapMs ?? BUSY_ATTEMPT_GAP_MS;
  const maxInLine = options.maxInLine ?? MAX_IN_LINE;
  const failedCheckMs = options.failedCheckMs ?? FAILED_CHECK_MS;

  // ---- auth.json (written by the command line, read fresh when it changes) ----

  /** DAYBOOK_AUTH_INTEGRITY=required: an auth.json without its integrity check is refused, not given one. */
  const authCheckRequired = /^required$/i.test(String(options.authIntegrity ?? env.DAYBOOK_AUTH_INTEGRITY ?? '').trim());
  const authRefused = new HttpError(503, 'auth-integrity', 'Daybook’s login file failed its check on the server. See the server log.');
  let authCache = { at: -1, value: null, refused: false };
  let authLoad = null;
  async function readAuth() {
    // The key is settled (and moved, when it now comes from the environment) before auth.json is trusted.
    const key = await encryptionKey();
    const at = await store.changedAt('auth.json');
    if (at !== authCache.at) {
      authLoad ??= (async () => {
        const latestAt = await store.changedAt('auth.json');
        if (latestAt !== authCache.at) {
          const value = latestAt ? await store.read('auth.json') : null;
          const check = value ? checkAuthMac(key, value) : 'ok';
          if (check === 'ok') {
            authCache = { at: latestAt, value, refused: false };
          } else if (check === 'bad' || authCheckRequired) {
            // Said once per version of the file; every request gets the same 503 until it is fixed.
            authCache = { at: latestAt, value: null, refused: true };
            console.error(
              check === 'bad'
                ? 'daybook: auth.json fails its integrity check: it was changed outside Daybook, or made with another key. Sign-in is refused. ' +
                    'If the key changed, put back the one it was made with; otherwise find out who can write the data folder, and start over with cli.mjs setup --force.'
                : 'daybook: auth.json has no integrity check (written by Daybook 1.0.28 or older) and DAYBOOK_AUTH_INTEGRITY=required, so sign-in is refused. ' +
                    'If you just upgraded, run cli.mjs migrate once.',
            );
          } else {
            // Written by an older version: given its integrity check now (and a secret kept in the clear is sealed).
            const next = withAuthMac(key, sealAuthSecret(key, value) ?? value);
            authCache = { at: await store.write('auth.json', next), value: next, refused: false };
            // The expected line after an upgrade, so not a warning; it is in the log either way.
            console.log(
              'daybook: auth.json had no integrity check (written by Daybook 1.0.28 or older); one was added. If you did not just upgrade, check who can write the data folder. ' +
                'Set DAYBOOK_AUTH_INTEGRITY=required to refuse such a file from now on.',
            );
          }
        }
      })().finally(() => {
        authLoad = null;
      });
      await authLoad;
    }
    if (authCache.refused) throw authRefused;
    return authCache.value;
  }
  async function writeAuth(value) {
    const next = withAuthMac(await encryptionKey(), value);
    authCache = { at: await store.write('auth.json', next), value: next, refused: false };
  }

  // ---- sessions.json ----

  let sessions = null;
  let sessionsAt = -1;
  let sessionLock = Promise.resolve();
  /** Serialises all read-modify-write operations on sessions.json in this process. */
  function withSessionLock(fn) {
    const run = sessionLock.then(fn, fn);
    sessionLock = run.catch(() => {});
    return run;
  }
  async function loadSessionsUnlocked() {
    const at = await store.changedAt('sessions.json');
    if (sessions && at === sessionsAt) return sessions;
    const key = await encryptionKey();
    // A damaged list only signs everybody out; failing here would refuse every sign-in, after it had spent its code.
    const list = at ? await store.readOrSetAside('sessions.json', []) : [];
    let unchecked = 0;
    let refused = 0;
    // Each entry carries its own integrity check: one added or changed outside Daybook is not a session.
    const loaded = (Array.isArray(list) ? list : []).flatMap((entry) => {
      if (!entry || typeof entry.tokenHash !== 'string') return [];
      const check = checkSessionMac(key, entry);
      if (check === 'bad' || (check === 'missing' && authCheckRequired)) {
        refused += 1;
        return [];
      }
      if (check === 'missing') unchecked += 1;
      const { mac, ...session } = entry;
      return [session];
    });
    sessions = loaded;
    sessionsAt = at;
    if (refused) console.error(`daybook: ${refused} entr${refused === 1 ? 'y' : 'ies'} of sessions.json failed the integrity check (changed outside Daybook, made with another key, or saved by an older version while DAYBOOK_AUTH_INTEGRITY=required) and ${refused === 1 ? 'is' : 'are'} not signed in`);
    // Saved by Daybook 1.0.28 or older: given their checks now, so nobody is signed out when DAYBOOK_AUTH_INTEGRITY=required is set later.
    if (unchecked) await saveSessions(loaded).catch((err) => console.warn('daybook: could not save sessions', err));
    return sessions;
  }
  async function loadSessions() {
    const at = await store.changedAt('sessions.json');
    if (sessions && at === sessionsAt) return sessions;
    return withSessionLock(() => loadSessionsUnlocked());
  }
  async function saveSessions(nextSessions, auth) {
    const key = await encryptionKey();
    const currentAuth = auth !== undefined ? auth : await readAuth().catch(() => null);
    const t = now();
    const kept = nextSessions.filter((s) => sessionActive(s, currentAuth, t));
    const at = await store.write('sessions.json', kept.map((s) => withSessionMac(key, s)));
    sessions = kept;
    sessionsAt = at;
    return kept;
  }

  function cookieFor(req, token, session) {
    const secure = secureFor(req);
    const parts = [`${cookieNameFor(req)}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
    if (secure) parts.push('Secure');
    // A "not my device" cookie dies with the browser; the server ends it after
    // its hours either way.
    if (session.trusted) parts.push(`Max-Age=${Math.floor((session.expires - now()) / 1000)}`);
    return parts.join('; ');
  }
  function clearedCookie(req) {
    return [`${cookieNameFor(req)}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', ...(secureFor(req) ? ['Secure'] : []), 'Max-Age=0'].join('; ');
  }

  /** The session the request's cookie belongs to, renewed if trusted; null when there is none. */
  async function authenticate(req) {
    const token = parseCookies(req.headers.cookie)[cookieNameFor(req)];
    if (!token || token.length > 200) return null;
    const auth = await readAuth();
    const list = await loadSessions();
    const hash = sha256(token);
    const t = now();
    const found = list.find((s) => safeEqual(s.tokenHash, hash));
    if (!sessionActive(found, auth, t)) return null;
    const session = { ...found, expires: Math.min(found.expires, endOf(found)) };
    if (session.trusted && t - session.lastSeen > RENEW_EVERY_MS) {
      let revoked = false;
      await withSessionLock(async () => {
        const latestAuth = await readAuth();
        const currentList = await loadSessionsUnlocked();
        const current = currentList.find((s) => safeEqual(s.tokenHash, hash));
        if (!sessionActive(current, latestAuth, t)) {
          revoked = true;
          return;
        }
        if (t - current.lastSeen > RENEW_EVERY_MS) {
          const renewed = { ...current, lastSeen: t, expires: Math.min(t + trustedMs, endOf(current)) };
          await saveSessions(currentList.map((s) => (s === current ? renewed : s)), latestAuth);
          session.lastSeen = renewed.lastSeen;
          session.expires = renewed.expires;
        } else {
          session.lastSeen = current.lastSeen;
          session.expires = Math.min(current.expires, endOf(current));
        }
      }).catch((err) => {
        if (err === authRefused) throw err;
        console.warn('daybook: could not save sessions', err);
      });
      if (revoked) return null;
    }
    return session;
  }

  async function startSession(req, trusted) {
    return withSessionLock(async () => {
      const list = await loadSessionsUnlocked();
      const t = now();
      const token = randomToken(32);
      const session = {
        id: randomToken(9),
        tokenHash: sha256(token),
        created: t,
        lastSeen: t,
        expires: t + Math.min(trusted ? trustedMs : untrustedMs, maxSessionMs),
        trusted: Boolean(trusted),
        agent: String(req.headers['user-agent'] ?? '').slice(0, 160),
        address: signInAddress(req),
      };
      // Oldest first out when somebody signs in more often than they sign out.
      const next = [...list, session].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, MAX_SESSIONS);
      await saveSessions(next);
      return { token, session };
    });
  }

  // ---- sign-in attempts: lockout per address, one check at a time ----

  const failures = new Map();
  const recentFailures = [];

  function lockedFor(key) {
    const entry = failures.get(key);
    const t = now();
    return entry && entry.lockedUntil > t ? entry.lockedUntil - t : 0;
  }
  function noteFailure(key) {
    const t = now();
    recentFailures.push(t);
    while (recentFailures.length && recentFailures[0] < t - HOUR) recentFailures.shift();
    let entry = failures.get(key);
    const quiet = entry && t - Math.max(entry.firstAt, entry.lockedUntil) > DAY;
    if (!entry || quiet || t - entry.firstAt > FAILURE_WINDOW_MS) {
      entry = { count: 0, firstAt: t, lockedUntil: 0, lockouts: quiet ? 0 : (entry?.lockouts ?? 0) };
    }
    entry.count += 1;
    if (entry.count >= FAILURES_BEFORE_LOCK) {
      entry.lockouts += 1;
      entry.lockedUntil = t + Math.min(FIRST_LOCK_MS * 2 ** (entry.lockouts - 1), MAX_LOCK_MS);
      // One line per lockout, so that somebody guessing passwords shows in the log.
      console.warn(`daybook: ${FAILURES_BEFORE_LOCK} failed sign-ins from ${key}; it is locked out for ${Math.round((entry.lockedUntil - t) / MINUTE)} minutes`);
      entry.count = 0;
      entry.firstAt = t;
    }
    failures.set(key, entry);
    if (failures.size > 10_000) failures.delete(failures.keys().next().value);
  }
  // Sign-ins are checked one at a time, in two lines. Addresses that signed in
  // before (auth.json `knownKeys`, at most KNOWN_KEYS) wait in their own line,
  // which goes first and is never full, so strangers flooding the other line
  // cannot keep the owner out. The strangers' line is capped at MAX_IN_LINE,
  // one attempt per address (IPv6: per /48, so one cheap allocation cannot
  // take every place). Either way an address has one attempt waiting at most.
  const waiting = { known: [], strangers: [] };
  const holding = new Set();
  let strangersInLine = 0;
  let pumping = false;
  /** The strangers' line counts IPv6 per /48: the first three groups of the /64 key. */
  const lineKeyOf = (key) => (key.includes(':') ? key.split(':').slice(0, 3).join(':') : key);

  async function attempt({ key, req, check }) {
    // Given up on by the client meanwhile: nobody waits for the answer.
    if (req.socket?.destroyed) throw new HttpError(499, 'gone', 'The client went away');
    const locked = lockedFor(key);
    if (locked) throw new HttpError(429, 'locked', 'Too many failed sign-ins from this address. Try again later.', locked);
    const t = now();
    const busy = recentFailures.filter((f) => f > t - HOUR).length >= BUSY_FAILURES_PER_HOUR;
    const gap = busy ? busyGapMs : attemptGapMs;
    if (gap > 0) await new Promise((r) => setTimeout(r, gap));
    return check();
  }
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      for (let item; (item = waiting.known.shift() ?? waiting.strangers.shift()); ) {
        try {
          item.resolve(await attempt(item));
        } catch (err) {
          item.reject(err);
        } finally {
          item.leave();
        }
      }
    } finally {
      pumping = false;
    }
  }
  /** Runs `check` after the ones before it (known addresses first), spaced out; slower while many attempts fail. */
  function inLine(key, req, check, known = false) {
    const slot = known ? `known ${key}` : `stranger ${lineKeyOf(key)}`;
    if (holding.has(slot) || (!known && strangersInLine >= maxInLine)) throw new HttpError(503, 'busy', 'Too many sign-ins at once. Try again in a moment.', 5000);
    holding.add(slot);
    if (!known) strangersInLine += 1;
    const leave = () => {
      holding.delete(slot);
      if (!known) strangersInLine -= 1;
    };
    return new Promise((resolve, reject) => {
      (known ? waiting.known : waiting.strangers).push({ key, req, check, resolve, reject, leave });
      void pump();
    });
  }

  /** How long one-time codes stay locked for the account (auth.json `codeLock`), 0 when they are not. */
  function codesLockedFor(auth, t = now()) {
    const until = Number(auth?.codeLock?.until) || 0;
    return until > t ? until - t : 0;
  }
  /** A wrong code typed with the right user name and password: counts toward the account's lock. */
  async function noteCodeFailure(auth, readAt) {
    if (readAt !== undefined && (await store.changedAt('auth.json')) !== readAt) return;
    const t = now();
    const prev = auth.codeLock && typeof auth.codeLock === 'object' ? auth.codeLock : null;
    // A day without a wrong code (after any lock ended) starts the count again.
    const quietSince = Math.max(Number(prev?.lastAt) || 0, Number(prev?.until) || 0);
    const fresh = !prev || t - quietSince > DAY;
    const count = fresh ? 1 : (Number(prev.count) || 0) + 1;
    let until = fresh ? 0 : Number(prev.until) || 0;
    if (count >= CODE_FAILURES_BEFORE_LOCK) {
      until = Math.max(until, t + Math.min(FIRST_LOCK_MS * 2 ** (count - CODE_FAILURES_BEFORE_LOCK), MAX_LOCK_MS));
      console.warn(
        `daybook: ${count} wrong authenticator codes typed with the right password; one-time codes are locked for the account until ${new Date(until).toISOString()}. ` +
          'The password may be known to someone else: change it (cli.mjs set-password). Recovery codes still work; cli.mjs unlock ends the lock.',
      );
    }
    const next = { ...auth, codeLock: { count, lastAt: t, until } };
    try {
      await writeAuth(next);
    } catch (err) {
      // A full disk: the count goes on in memory, and the answer stays the usual one (a 500 would say that the password was right).
      console.error('daybook: could not save the count of wrong codes', err);
      if (authCache.at === readAt) authCache = { ...authCache, value: next };
    }
  }

  /**
   * Checks user name, password and code (or a recovery code) as one, so an
   * answer never says which of them was wrong. Spends the code: a one-time
   * code cannot be used twice, a recovery code is struck off.
   *
   * Wrong codes typed with the right user name and password also count for the
   * whole account, whatever the address (see CODE_FAILURES_BEFORE_LOCK): while
   * that lock lasts a 6-digit code is not even checked, but a recovery code
   * still works. The answer stays the same generic 401, so it never says that
   * the password was right.
   */
  async function checkCredentials(req, { username, password, code }, { needUsername = true } = {}) {
    const key = clientKey(signInAddress(req));
    const locked = lockedFor(key);
    if (locked) throw new HttpError(429, 'locked', 'Too many failed sign-ins from this address. Try again later.', locked);
    const knownKeys = (await readAuth())?.knownKeys;
    const known = Array.isArray(knownKeys) && knownKeys.includes(key);
    return inLine(
      key,
      req,
      async () => {
        // Real time, not `now()`: what an attacker could measure. The wait stays in line, so
        // the next attempt cannot start sooner after a failure that wrote nothing either.
        const started = Date.now();
        const padFailure = () => new Promise((r) => setTimeout(r, Math.max(0, failedCheckMs - (Date.now() - started))));
        const auth = await readAuth();
        if (!auth) throw new HttpError(503, 'setup', 'Daybook is not set up yet. Run the setup command on the server.');
        const readAt = authCache.at;
        const nameOk = !needUsername || safeEqual(String(username ?? '').trim().toLowerCase(), String(auth.username).toLowerCase());
        const passwordOk = await verifyPassword(String(password ?? ''), auth.passwordHash);
        const typed = String(code ?? '').trim();
        const codesLocked = codesLockedFor(auth) > 0;
        let step = null;
        let recoveryIndex = -1;
        let checked = false;
        if (/^\d{3}\s?\d{3}$/.test(typed)) {
          if (!codesLocked) {
            let secret;
            try {
              secret = authTotpSecret(await encryptionKey(), auth);
            } catch {
              console.error('daybook: the authenticator secret does not open with the configured key; use cli.mjs reset-2fa, or put back the key it was sealed with');
            }
            if (secret) step = verifyTotp(secret, typed, { nowMs: now(), lastStep: auth.lastTotpStep ?? -1 });
            checked = true;
          }
        } else if (typed) {
          const hash = sha256(normaliseRecoveryCode(typed));
          recoveryIndex = (auth.recoveryCodes ?? []).findIndex((h) => safeEqual(h, hash));
          checked = true;
        }
        if (!(nameOk && passwordOk && (step !== null || recoveryIndex >= 0))) {
          noteFailure(key);
          // Only a guess at the code with the right password counts for the account; a wrong password never does.
          if (nameOk && passwordOk && checked) await noteCodeFailure(auth, readAt);
          await padFailure();
          throw new HttpError(401, 'credentials', 'Wrong user name, password or code.');
        }
        const currentAt = await store.changedAt('auth.json');
        if (currentAt !== readAt) {
          await padFailure();
          throw new HttpError(401, 'credentials', 'Wrong user name, password or code.');
        }
        failures.delete(key);
        const next = { ...auth };
        delete next.codeLock;
        if (step !== null) next.lastTotpStep = step;
        if (recoveryIndex >= 0) next.recoveryCodes = auth.recoveryCodes.filter((_, i) => i !== recoveryIndex);
        next.knownKeys = [key, ...(Array.isArray(auth.knownKeys) ? auth.knownKeys : []).filter((k) => k !== key)].slice(0, KNOWN_KEYS);
        await writeAuth(next);
        return { usedRecoveryCode: recoveryIndex >= 0, recoveryCodesLeft: (next.recoveryCodes ?? []).length };
      },
      known,
    );
  }

  // ---- the Fastmail app password ----

  let keyPromise;
  /** The sealing key. The first call settles where it lives and moves secrets over from secret.key if need be. */
  const encryptionKey = () => (keyPromise ??= store.encryptionKey(env.DAYBOOK_ENCRYPTION_KEY, env.DAYBOOK_ENCRYPTION_KEY_FILE, (line) => console.warn(line)));
  let fastmailCache = { at: -1, value: null, failed: false };
  /**
   * The app password from the server's settings: DAYBOOK_FASTMAIL_APP_PASSWORD,
   * else the file DAYBOOK_FASTMAIL_APP_PASSWORD_FILE names (a Docker secret,
   * which `docker inspect` does not show). Read once, at the start.
   */
  const environmentPassword = (() => {
    if (env.DAYBOOK_FASTMAIL_APP_PASSWORD) return env.DAYBOOK_FASTMAIL_APP_PASSWORD;
    const file = (env.DAYBOOK_FASTMAIL_APP_PASSWORD_FILE ?? '').trim();
    if (!file) return '';
    try {
      // The file's last line break is not part of the password.
      return readFileSync(file, 'utf8').replace(/\r?\n$/, '');
    } catch {
      throw new Error(`DAYBOOK_FASTMAIL_APP_PASSWORD_FILE is set but ${file} cannot be read`);
    }
  })();

  /** The stored login (settings page) or the one from the environment; null when neither is set. */
  async function fastmailCredentials() {
    await encryptionKey(); // settled first: a key move rewrites fastmail.json
    const at = await store.changedAt('fastmail.json');
    if (at !== fastmailCache.at) {
      let value = null;
      let failed = false;
      if (at) {
        const saved = await store.read('fastmail.json');
        if (saved?.box && saved.username) {
          try {
            value = { username: saved.username, password: open(await encryptionKey(), saved.box), setAt: saved.setAt, source: 'settings' };
          } catch {
            console.error('daybook: the saved Fastmail password does not open with the configured key; save it again in Settings, or put back the key it was sealed with');
            failed = true;
          }
        }
      }
      fastmailCache = { at, value, failed };
    }
    if (fastmailCache.failed) return null;
    if (fastmailCache.value) return fastmailCache.value;
    const username = (env.DAYBOOK_FASTMAIL_USERNAME ?? '').trim();
    const password = environmentPassword;
    return username && password ? { username, password, setAt: null, source: 'environment' } : null;
  }

  /** Whether the server's settings (environment) hold a Fastmail login to fall back on. */
  function environmentLogin() {
    return !!((env.DAYBOOK_FASTMAIL_USERNAME ?? '').trim() && environmentPassword);
  }

  // ---- HTTP: /api/daybook/... ----

  function requireSameSite(req) {
    if (!hostHeaderAllowed(req.headers.host, hosts)) throw new HttpError(421, 'misdirected', 'This server does not answer for that host name');
    if (isCrossSite(req, trustProxy > 0 && fromTrustedProxy(req, trustedProxies, true))) throw new HttpError(403, 'cross-site', 'Cross-site requests are not allowed');
  }
  function requireChangeHeader(req) {
    if (req.headers[REQUEST_HEADER] !== '1') throw new HttpError(403, 'request-header', `Missing ${REQUEST_HEADER} header`);
  }
  async function requireSession(req) {
    const session = await authenticate(req);
    if (!session) throw new HttpError(401, 'signin', 'Sign in first.');
    return session;
  }
  function requireTrusted(session) {
    if (!session.trusted) throw new HttpError(403, 'untrusted', 'Not available when signed in on a device that isn\'t yours.');
  }
  const publicSession = (s, current) => ({
    id: s.id,
    created: s.created,
    lastSeen: s.lastSeen,
    expires: s.expires,
    trusted: s.trusted,
    agent: s.agent,
    current: s.id === current?.id,
  });

  async function route(req, res, path) {
    const method = (req.method ?? 'GET').toUpperCase();
    requireSameSite(req);
    if (method !== 'GET' && method !== 'HEAD') requireChangeHeader(req);

    if (path === 'session' && method === 'GET') {
      const setup = Boolean(await readAuth());
      const session = setup ? await authenticate(req) : null;
      // The server renews a trusted session while it is used; the cookie's Max-Age follows here (the app asks at every start).
      const token = parseCookies(req.headers.cookie)[cookieNameFor(req)];
      return sendJson(
        res,
        200,
        {
          setup,
          authenticated: Boolean(session),
          ...(session ? { username: (await readAuth()).username, trusted: session.trusted, expires: session.expires, sessionId: session.id } : {}),
        },
        session?.trusted ? { 'set-cookie': cookieFor(req, token, session) } : {},
      );
    }

    if (path === 'login' && method === 'POST') {
      const body = await readJsonBody(req);
      requireText(body, 'username', 'password', 'code');
      const result = await checkCredentials(req, body);
      const { token, session } = await startSession(req, body.trusted === true);
      return sendJson(
        res,
        200,
        { ok: true, trusted: session.trusted, expires: session.expires, sessionId: session.id, ...(result.usedRecoveryCode ? { recoveryCodesLeft: result.recoveryCodesLeft } : {}) },
        { 'set-cookie': cookieFor(req, token, session) },
      );
    }

    if (path === 'logout' && method === 'POST') {
      // The browser gives up its cookie even when the session cannot be struck off (a full disk, say).
      res.setHeader('set-cookie', clearedCookie(req));
      const session = await authenticate(req);
      if (session) {
        await withSessionLock(async () => {
          const list = await loadSessionsUnlocked();
          await saveSessions(list.filter((s) => s.id !== session.id));
        });
      }
      return sendJson(res, 204);
    }

    if (path === 'sessions' && method === 'GET') {
      const session = await requireSession(req);
      const auth = await readAuth();
      const t = now();
      const list = (await loadSessions()).filter((s) => sessionActive(s, auth, t));
      return sendJson(res, 200, { sessions: list.map((s) => publicSession(s, session)) });
    }

    if (path === 'sessions/revoke-others' && method === 'POST') {
      const session = await requireSession(req);
      requireTrusted(session);
      await withSessionLock(async () => {
        const list = await loadSessionsUnlocked();
        await saveSessions(list.filter((s) => s.id === session.id));
      });
      return sendJson(res, 204);
    }

    const revoke = /^sessions\/([A-Za-z0-9_-]{1,40})$/.exec(path);
    if (revoke && method === 'DELETE') {
      const session = await requireSession(req);
      if (revoke[1] !== session.id) requireTrusted(session);
      await withSessionLock(async () => {
        const list = await loadSessionsUnlocked();
        const next = list.filter((s) => s.id !== revoke[1]);
        if (next.length === list.length) throw new HttpError(404, 'not-found', 'No such session');
        await saveSessions(next);
      });
      return sendJson(res, 204, undefined, revoke[1] === session.id ? { 'set-cookie': clearedCookie(req) } : {});
    }

    if (path === 'fastmail' && method === 'GET') {
      await requireSession(req);
      const creds = await fastmailCredentials();
      return sendJson(res, 200, { origin: davOrigin, carddavOrigin, source: creds?.source ?? 'none', username: creds?.username ?? null, setAt: creds?.setAt ?? null, environment: environmentLogin() });
    }

    if (path === 'places' && method === 'GET') {
      const session = await requireSession(req);
      if (!placesUrl || /^off$/i.test(placesUrl)) throw new HttpError(404, 'off', 'Address search is switched off on this server.');
      const params = new URL(req.url ?? '/', 'http://x').searchParams;
      const q = (params.get('q') ?? '').trim().slice(0, 200).toWellFormed();
      if (q.length < 3) return sendJson(res, 200, { places: [] });
      const minute = Math.floor(now() / MINUTE);
      const budget = placeBudget.get(session.id);
      const used = budget && budget.minute === minute ? budget.used : 0;
      if (used >= 60) throw new HttpError(429, 'busy', 'Too many address searches; wait a moment.', MINUTE);
      placeBudget.set(session.id, { minute, used: used + 1 });
      if (placeBudget.size > 1000) placeBudget.delete(placeBudget.keys().next().value);
      // Daybook: exact US street addresses (with house number) from the Census geocoder.
      if (params.get('source') === 'census') {
        if (!looksLikeStreetAddress(q) || !addressUrl || /^off$/i.test(addressUrl)) return sendJson(res, 200, { places: [] });
        const curl = `${addressUrl}?address=${encodeURIComponent(q)}&benchmark=Public_AR_Current&format=json`;
        const hit = placeCache.get(curl);
        if (hit && hit.at > now() - 10 * MINUTE) return sendJson(res, 200, { places: hit.places });
        let found;
        try {
          found = censusFrom(await fetchPlaces(curl));
        } catch {
          return sendJson(res, 200, { places: [] });
        }
        placeCache.set(curl, { at: now(), places: found });
        if (placeCache.size > 300) placeCache.delete(placeCache.keys().next().value);
        return sendJson(res, 200, { places: found });
      }
      // Number(null) is 0: a missing coordinate must not bias the search to 0,0.
      const latText = (params.get('lat') ?? '').trim();
      const lonText = (params.get('lon') ?? '').trim();
      const lat = latText ? Number(latText) : NaN;
      const lon = lonText ? Number(lonText) : NaN;
      const bias = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? `&lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}` : '';
      const url = `${placesUrl}?q=${encodeURIComponent(q)}&limit=6&lang=en${bias}`;
      const cached = placeCache.get(url);
      if (cached && cached.at > now() - 10 * MINUTE) return sendJson(res, 200, { places: cached.places });
      let answer;
      try {
        answer = await fetchPlaces(url);
      } catch {
        throw new HttpError(502, 'places-unreachable', 'The address search is out of reach right now.');
      }
      const places = placesFrom(answer);
      placeCache.set(url, { at: now(), places });
      if (placeCache.size > 300) placeCache.delete(placeCache.keys().next().value);
      return sendJson(res, 200, { places });
    }

    if (path === 'weather' && method === 'GET') {
      const session = await requireSession(req);
      requireChangeHeader(req);
      if (!weatherUrl || /^off$/i.test(weatherUrl)) throw new HttpError(404, 'off', 'Weather is switched off on this server.');
      const params = new URL(req.url ?? '/', 'http://x').searchParams;
      const latText = (params.get('lat') ?? '').trim();
      const lonText = (params.get('lon') ?? '').trim();
      const lat = latText ? Number(latText) : NaN;
      const lon = lonText ? Number(lonText) : NaN;
      if (!latText || !lonText || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new HttpError(400, 'bad-position', 'Give a latitude and longitude.');
      const minute = Math.floor(now() / MINUTE);
      const budget = weatherBudget.get(session.id);
      const used = budget && budget.minute === minute ? budget.used : 0;
      if (used >= 20) throw new HttpError(429, 'busy', 'Too many weather requests; wait a moment.', MINUTE);
      weatherBudget.set(session.id, { minute, used: used + 1 });
      if (weatherBudget.size > 1000) weatherBudget.delete(weatherBudget.keys().next().value);
      // Two decimals is about a kilometre: a town, not a house. Only these numbers go upstream.
      const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
      const hit = weatherCache.get(key);
      if (hit && hit.at > now() - 3 * HOUR) return sendJson(res, 200, { days: hit.days, cached: true });
      const url = `${weatherUrl}?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&past_days=7&forecast_days=14`;
      let days;
      try {
        days = weatherFrom(await fetchPlaces(url));
      } catch {
        throw new HttpError(502, 'weather-unreachable', 'The weather service is out of reach right now.');
      }
      weatherCache.set(key, { at: now(), days });
      if (weatherCache.size > 200) weatherCache.delete(weatherCache.keys().next().value);
      return sendJson(res, 200, { days });
    }

    if (path === 'fastmail' && method === 'PUT') {
      const session = await requireSession(req);
      requireTrusted(session);
      const body = await readJsonBody(req);
      requireText(body, 'username', 'appPassword', 'password', 'code');
      const username = String(body.username ?? '').trim();
      const appPassword = String(body.appPassword ?? '');
      if (!username || !appPassword) throw new HttpError(400, 'missing', 'Enter the Fastmail login and the new app password.');
      await checkCredentials(req, body, { needUsername: false });
      let accepted;
      try {
        accepted = await testCredentials(username, appPassword);
      } catch {
        throw new HttpError(502, 'fastmail-unreachable', 'Couldn\'t reach Fastmail to test the app password. Nothing was changed.');
      }
      if (!accepted) throw new HttpError(400, 'fastmail-rejected', 'Fastmail refused that login and app password. Nothing was changed.');
      const setAt = now();
      await store.write('fastmail.json', { username, box: seal(await encryptionKey(), appPassword), setAt });
      return sendJson(res, 200, { source: 'settings', username, setAt });
    }

    if (path === 'fastmail' && method === 'DELETE') {
      const session = await requireSession(req);
      requireTrusted(session);
      const body = await readJsonBody(req);
      requireText(body, 'password', 'code');
      // Without a login in the server's settings this would leave Daybook with none at all.
      if (!environmentLogin()) throw new HttpError(409, 'no-environment', 'The server’s settings hold no Fastmail login to go back to.');
      await checkCredentials(req, body, { needUsername: false });
      await store.write('fastmail.json', {});
      const creds = await fastmailCredentials();
      return sendJson(res, 200, { source: creds?.source ?? 'none', username: creds?.username ?? null });
    }

    throw new HttpError(404, 'not-found', 'Not found');
  }

  /** Answers /api/daybook/... requests; false for every other path. */
  async function handleApi(req, res) {
    const pathname = (req.url ?? '').split('?')[0];
    if (!pathname.startsWith(API_PREFIX)) return false;
    try {
      await route(req, res, pathname.slice(API_PREFIX.length).replace(/\/$/, ''));
    } catch (err) {
      if (err instanceof HttpError) sendError(res, err);
      else {
        console.error('daybook:', err);
        sendError(res, new HttpError(500, 'server', 'Something went wrong on the server.'));
      }
    }
    return true;
  }

  /**
   * Wraps the DAV proxy: only signed-in sessions get through; browser
   * credentials are dropped; the stored Fastmail login is added for the
   * Fastmail origin and for nothing else. Hosts other than Fastmail and
   * DAYBOOK_FEED_HOSTS are refused.
   */
  async function guardProxy(req, res, proxy) {
    const pathname = (req.url ?? '').split('?')[0];
    if (pathname !== PROXY_PATH && pathname !== `${PROXY_PATH}/`) return proxy(req, res);
    const refuse = (status, code, message) => {
      sendError(res, new HttpError(status, code, message), { [PROXY_ERROR_HEADER]: '1' });
      return true;
    };
    try {
      // A page that points its own name at this server (DNS rebinding) is turned away first.
      if (!hostHeaderAllowed(req.headers.host, hosts)) return refuse(421, 'misdirected', 'This server does not answer proxy requests for that host name');
      if (!(await readAuth())) return refuse(503, 'daybook-setup', 'Daybook is not set up yet. Run the setup command on the server.');
      if (!(await authenticate(req))) return refuse(401, 'daybook-signin', 'Sign in to Daybook first.');
      delete req.headers.authorization;
      delete req.headers['proxy-authorization'];
      const target = req.headers[TARGET_HEADER];
      // A preflight or a malformed target is the proxy's to answer; it gets no credentials.
      if (typeof target === 'string' && target) {
        let url;
        try {
          url = new URL(target);
        } catch {
          return proxy(req, res);
        }
        const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
        if (url.origin === davOrigin || url.origin === carddavOrigin) {
          const creds = await fastmailCredentials();
          if (!creds) return refuse(503, 'daybook-fastmail', 'No Fastmail app password is set on the server. Add one in Settings or in the server’s environment (DAYBOOK_FASTMAIL_APP_PASSWORD or DAYBOOK_FASTMAIL_APP_PASSWORD_FILE).');
          req.headers.authorization = `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString('base64')}`;
        } else if (hostname === davHost || hostname === carddavHost) {
          return refuse(403, 'daybook-origin', `Only ${davOrigin} and ${carddavOrigin} are used for Fastmail.`);
        } else if (feedHosts.includes('*') || (feedHosts.length > 0 && hostAllowed(hostname, feedHosts))) {
          // Calendar feeds (subscriptions): read only and with no credentials;
          // the proxy below still refuses private, loopback and LAN addresses.
          const method = (req.method ?? 'GET').toUpperCase();
          if (method !== 'GET' && method !== 'HEAD') return refuse(403, 'daybook-method', 'Only Fastmail is written to; other calendars are read.');
        } else {
          // hostAllowed() lets everything through for an empty list; here an empty list means Fastmail only.
          return refuse(403, 'daybook-host', `Daybook only relays to Fastmail. ${hostname} isn't in DAYBOOK_FEED_HOSTS.`);
        }
      }
    } catch (err) {
      // auth.json refused (its integrity check): already logged, and said plainly to the app.
      if (err instanceof HttpError) return refuse(err.status, `daybook-${err.code}`, err.message);
      console.error('daybook:', err);
      return refuse(500, 'server', 'Something went wrong on the server.');
    }
    return proxy(req, res);
  }

  /**
   * With DAYBOOK_TUNNEL_ONLY: a request that did not come through the reverse
   * proxy is sent to the public address (pages) or refused (anything else).
   * The container's own health check (loopback) is answered. True when handled.
   */
  function redirectDirect(req, res) {
    if (!tunnelOnly || fromLoopback(req) || fromTrustedProxy(req, trustedProxies, true)) return false;
    const method = (req.method ?? 'GET').toUpperCase();
    const path = String(req.url ?? '/');
    if (method === 'GET' || method === 'HEAD') {
      // Only a path of this site: never another host ("//evil.example").
      const target = path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/\\') ? publicUrl + path : publicUrl + '/';
      res.writeHead(308, { location: target, 'cache-control': 'no-store', 'content-length': 0 });
      res.end();
    } else {
      sendJson(res, 403, { error: `Open Daybook at ${publicUrl}`, code: 'use-public-address' });
    }
    return true;
  }

  /**
   * Settles the key (a failure stops the start), then reads auth.json and the
   * sessions once, so files from an older version get their integrity checks
   * at the start. A file refused here is refused (and logged) per request too.
   */
  async function ready() {
    await encryptionKey();
    await readAuth().catch(() => {});
    await loadSessions().catch(() => {});
  }

  return { handleApi, guardProxy, authenticate, fastmailCredentials, redirectDirect, ready, davOrigin, carddavOrigin, store };
}
