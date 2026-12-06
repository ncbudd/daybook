export function hashPassword(password: string, params?: { N: number; r: number; p: number; keyLength: number }): Promise<string>;
export function verifyPassword(password: string, stored: string): Promise<boolean>;
export function safeEqual(a: string, b: string): boolean;
export function sha256(text: string): string;
export function randomToken(bytes?: number): string;
export function base32Encode(buffer: Uint8Array): string;
export function base32Decode(text: string): Buffer;
export const TOTP_STEP_SECONDS: number;
export function newTotpSecret(): string;
export function totpAt(secret: string, step: number, digits?: number): string;
export function totpStep(nowMs?: number): number;
export function verifyTotp(secret: string, code: string, options?: { nowMs?: number; lastStep?: number; window?: number }): number | null;
export function totpUri(secret: string, account: string, issuer?: string): string;
export function newRecoveryCodes(count?: number): string[];
export function normaliseRecoveryCode(code: string): string;
export function seal(key: Uint8Array, plaintext: string): string;
export function open(key: Uint8Array, box: string): string;
export function sealAuthSecret<T extends { totpSecret?: string }>(key: Uint8Array, auth: T): (Omit<T, 'totpSecret'> & { totpBox: string }) | null;
export function authTotpSecret(key: Uint8Array, auth: { totpBox?: string; totpSecret?: string } | null | undefined): string | undefined;
/** `auth` with a fresh integrity check (`mac`: HMAC-SHA256 over every other field, keyed from the sealing key). */
export function withAuthMac<T extends object>(key: Uint8Array, auth: T): Omit<T, 'mac'> & { mac: string };
/** "ok", "missing" (no check yet: written by Daybook 1.0.28 or older) or "bad" (changed outside Daybook, or another key). */
export function checkAuthMac(key: Uint8Array, auth: unknown): 'ok' | 'missing' | 'bad';
/** A sessions.json entry with a fresh integrity check (`mac`). */
export function withSessionMac<T extends object>(key: Uint8Array, session: T): Omit<T, 'mac'> & { mac: string };
/** The same answers as checkAuthMac, for one sessions.json entry. */
export function checkSessionMac(key: Uint8Array, session: unknown): 'ok' | 'missing' | 'bad';
