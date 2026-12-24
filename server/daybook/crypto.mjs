// Daybook: the small cryptographic building blocks of the sign-in.
//
// Everything here is Node's own crypto, so the server stays free of
// dependencies: scrypt for the password, RFC 6238 one-time codes (the ones an
// authenticator app shows), random tokens for sessions and recovery codes,
// and AES-256-GCM for the Fastmail app password kept on disk.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';

/**
 * scrypt cost: 2^15 rounds three times over, about 150 ms and 32 MiB per check on a
 * home server (OWASP's setting for this N). A hash carries its own cost, so one made
 * with p = 1 (Daybook 1.0.36 and older) keeps working until the next set-password.
 */
const SCRYPT = { N: 32768, r: 8, p: 3, keyLength: 32 };

function scrypt(password, salt, { N, r, p, keyLength }) {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keyLength, { N, r, p, maxmem: 128 * N * r * 2 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** `scrypt$N$r$p$salt$hash`, both in base64url. */
export async function hashPassword(password, params = SCRYPT) {
  if (typeof password !== 'string' || !password) throw new Error('A password is required');
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize('NFC'), salt, params);
  return ['scrypt', params.N, params.r, params.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

/** Whether `password` matches a `hashPassword` result. A malformed hash never matches. */
export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0) || N > 2 ** 20 || r > 32 || p > 16) return false;
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (!salt.length || !expected.length) return false;
  const key = await scrypt(password.normalize('NFC'), salt, { N, r, p, keyLength: expected.length });
  return timingSafeEqual(key, expected);
}

/** Compares two strings without telling how much of them matched. */
export function safeEqual(a, b) {
  const x = createHash('sha256').update(String(a)).digest();
  const y = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(x, y);
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('base64url');
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

// ---- Base32 (RFC 4648), the alphabet authenticator apps take secrets in ----

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const index = B32.indexOf(ch);
    if (index < 0) throw new Error('Not a base32 secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// ---- One-time codes (RFC 6238 TOTP: SHA-1, 6 digits, 30 s) ----

export const TOTP_STEP_SECONDS = 30;

/** A new secret for an authenticator app: 20 random bytes, base32. */
export function newTotpSecret() {
  return base32Encode(randomBytes(20));
}

/** The code for time step `step` (seconds since 1970 / 30). */
export function totpAt(secret, step, digits = 6) {
  const key = base32Decode(secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  const number = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return String(number).padStart(digits, '0');
}

export function totpStep(nowMs = Date.now()) {
  return Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
}

/**
 * The time step `code` belongs to, or null. One step either side is accepted
 * for clock drift; a step at or before `lastStep` is refused, so a code that
 * was seen once (over a shoulder, in a log) cannot be used again.
 */
export function verifyTotp(secret, code, { nowMs = Date.now(), lastStep = -1, window = 1 } = {}) {
  const digits = String(code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(digits)) return null;
  const now = totpStep(nowMs);
  let found = null;
  // Every candidate is computed, so the time taken says nothing about which matched.
  for (let step = now - window; step <= now + window; step++) {
    if (safeEqual(totpAt(secret, step), digits) && step > lastStep && found === null) found = step;
  }
  return found;
}

/** The URI an authenticator app reads from a QR code or a link. */
export function totpUri(secret, account, issuer = 'Daybook') {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${TOTP_STEP_SECONDS}`;
}

// ---- Recovery codes ----

/** Ten single-use codes like `7KQ4-M9TX-2HDP`: no 0/O or 1/I to misread. */
export function newRecoveryCodes(count = 10) {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: count }, () => {
    const bytes = randomBytes(12);
    const chars = [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
    return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  });
}

export function normaliseRecoveryCode(code) {
  return String(code ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '');
}

// ---- Secret box (AES-256-GCM) ----

/** The IV and tag sizes `seal` writes; `open` takes no other. */
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

/** `v1.iv.tag.ciphertext`, base64url. `key` is 32 bytes. */
export function seal(key, plaintext) {
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_BYTES });
  const data = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}

/**
 * The plaintext of a `seal` result; throws if the box was changed or the key
 * is another. Only a 12-byte IV and the full 16-byte tag are taken: GCM would
 * also check a tag cut short (down to 4 bytes), which is far easier to forge.
 */
export function open(key, box) {
  const parts = String(box).split('.');
  const [version, iv, tag, data] = parts;
  if (parts.length !== 4 || version !== 'v1' || !iv || !tag) throw new Error('Not a sealed value');
  const ivBytes = Buffer.from(iv, 'base64url');
  const tagBytes = Buffer.from(tag, 'base64url');
  if (ivBytes.length !== GCM_IV_BYTES || tagBytes.length !== GCM_TAG_BYTES) throw new Error('Not a sealed value');
  const decipher = createDecipheriv('aes-256-gcm', key, ivBytes, { authTagLength: GCM_TAG_BYTES });
  decipher.setAuthTag(tagBytes);
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

// ---- The authenticator secret in auth.json, sealed like the Fastmail password ----

/**
 * `auth` with a plaintext `totpSecret` replaced by `totpBox` (a `seal` result,
 * so the field is versioned by the box's own `v1.` prefix), or null when there
 * is no plaintext secret to seal.
 */
export function sealAuthSecret(key, auth) {
  if (!auth || typeof auth.totpSecret !== 'string' || !auth.totpSecret) return null;
  const next = { ...auth, totpBox: seal(key, auth.totpSecret) };
  delete next.totpSecret;
  return next;
}

/** The authenticator secret of an auth record, opened with `key` when sealed; undefined when it has none. */
export function authTotpSecret(key, auth) {
  if (auth?.totpBox) return open(key, auth.totpBox);
  return auth?.totpSecret;
}

// ---- The integrity check of auth.json and of each session ----
//
// The sealing key keeps the secrets in the data folder unreadable; this keeps
// the rest of auth.json (user name, password hash, recovery codes, ...) and
// the list of signed-in browsers from being changed or added to by someone who
// can write the folder but has not got the key. `mac` is an HMAC-SHA256 over
// every other field, with a key derived from the sealing key (HKDF) for each
// kind of record, so the sealing key itself is never used for two things.

/** JSON with the keys of every object sorted: the same record gives the same text however it was laid out. */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function recordMac(key, kind, record) {
  const { mac, ...rest } = record;
  const macKey = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), `daybook ${kind} integrity v1`, 32));
  // Through JSON first: what is checked is exactly what the file holds.
  return createHmac('sha256', macKey).update(canonicalJson(JSON.parse(JSON.stringify(rest)))).digest('base64url');
}

function withMac(key, kind, record) {
  const { mac, ...rest } = record;
  return { ...rest, mac: recordMac(key, kind, rest) };
}

function checkMac(key, kind, record) {
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.mac === undefined) return 'missing';
  return typeof record.mac === 'string' && safeEqual(record.mac, recordMac(key, kind, record)) ? 'ok' : 'bad';
}

/** `auth` with a fresh integrity check (`mac`), ready to be written. */
export const withAuthMac = (key, auth) => withMac(key, 'auth.json', auth);

/**
 * "ok" when auth.json's integrity check matches under `key`; "missing" when it
 * has none (written by Daybook 1.0.28 or older); "bad" when it does not match:
 * changed outside Daybook, or made with another key.
 */
export const checkAuthMac = (key, auth) => checkMac(key, 'auth.json', auth);

/** A session record with a fresh integrity check, as sessions.json keeps it. */
export const withSessionMac = (key, session) => withMac(key, 'session', session);

/** The same three answers as checkAuthMac, for one entry of sessions.json. */
export const checkSessionMac = (key, session) => checkMac(key, 'session', session);
