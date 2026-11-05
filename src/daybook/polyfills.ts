// Daybook: what browsers leave out on a plain-http page.
//
// crypto.randomUUID exists only in secure contexts (HTTPS, localhost), but the
// app uses it for account, calendar and event ids, and Daybook is also opened
// as http://<server>:<port> on the home network. crypto.getRandomValues is
// there in every context, so an RFC 4122 version 4 id is made from it.
// (crypto.subtle, the service worker and Web Locks stay missing on such a
// page; the app already copes without them, it just can't install or work
// offline there. Use the https:// address for that.)

export function randomUuidFallback(): `${string}-${string}-${string}-${string}-${string}` {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

if (typeof crypto !== 'undefined' && typeof crypto.randomUUID !== 'function' && typeof crypto.getRandomValues === 'function') {
  Object.defineProperty(crypto, 'randomUUID', { value: randomUuidFallback, configurable: true, writable: true });
}
