// Daybook: the Fastmail contacts, kept on the device for suggestions.
//
// The Where field suggests contacts' addresses and the participants field
// their e-mail addresses. Contacts are read (never changed) over CardDAV from
// carddav.fastmail.com: in the browser through the Daybook relay, which adds
// the server's login; in the Android app directly, with the phone's own app
// password. The copy is kept in IndexedDB, so suggestions work offline; it is
// refreshed when the app starts, at most every 6 hours.
import { create } from 'zustand';
import { daybookApi } from '@/daybook/api';
import { daybookMode } from '@/daybook/mode';
import { parseBday, type Birthday } from '@/daybook/bday';
import { transportFor } from '@/lib/platform';
import { loadValue, saveValue } from '@/lib/storage';
import { onAccountRemoved, useData, type Account } from '@/store/data';

export interface Contact {
  name: string;
  emails: string[];
  addresses: string[];
  org?: string;
  /** Daybook: the BDAY of the card, for the generated birthdays calendar (src/daybook/birthdays.ts). */
  birthday?: Birthday;
}

const CACHE_KEY = 'contacts';
/** 2: contacts carry their birthday. */
const CACHE_VERSION = 2;
const REFRESH_MS = 6 * 60 * 60 * 1000;
/**
 * Daybook: a field that suggests people or places refreshes them when they are
 * older than this, so a contact changed on the phone (DAVx5) or in Fastmail a
 * minute ago is there by the time it is typed.
 */
export const FIELD_REFRESH_MS = 2 * 60 * 1000;
const MAX_CONTACTS = 5000;
export const DEFAULT_CARDDAV = 'https://carddav.fastmail.com';

interface ContactsState {
  contacts: Contact[];
  fetchedAt: number;
  loaded: boolean;
  /** What the last download was of; the next one is left out while the server says nothing changed. */
  seen?: Seen;
}

/** Where the address books of an account are, and their state when they were last downloaded. */
interface Seen {
  /** The account and server it holds for. */
  source: string;
  home: string;
  /** Every book with the server's mark of its state; missing when a book had none. */
  mark?: string;
}

export const useContacts = create<ContactsState>(() => ({ contacts: [], fetchedAt: 0, loaded: false }));

// ---- vCard ----

function unescapeText(value: string): string {
  return value.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();
}

/** Splits on `sep` where it is not escaped. */
function splitUnescaped(value: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '\\' && i + 1 < value.length) {
      cur += c + value[i + 1];
      i++;
    } else if (c === sep) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** "street, town, region postcode, country" from a vCard ADR value. */
export function formatAdr(value: string): string {
  const [, extended, street, locality, region, postcode, country] = splitUnescaped(value, ';').map(unescapeText);
  const line1 = [street, extended].filter(Boolean).join(' ');
  const regionPost = [region, postcode].filter(Boolean).join(' ');
  return [line1, locality, regionPost, country].filter(Boolean).join(', ');
}

/** First `:` outside double-quoted vCard parameter values. */
function indexOfColon(line: string): number {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ':' && !quoted) return i;
  }
  return -1;
}

/** The contacts in a text of one or more vCards (3.0 or 4.0). Groups and nameless cards without an e-mail or address are left out. */
export function parseVCards(text: string): Contact[] {
  const out: Contact[] = [];
  const unfolded = text.replace(/\r?\n[ \t]/g, '');
  for (const card of unfolded.split(/BEGIN:VCARD/i).slice(1)) {
    const body = card.split(/END:VCARD/i)[0];
    let name = '';
    let n = '';
    let org = '';
    let kind = '';
    let birthday: Birthday | undefined;
    const emails: string[] = [];
    const addresses: string[] = [];
    for (const line of body.split(/\r?\n/)) {
      const colon = indexOfColon(line);
      if (colon < 1) continue;
      // "item1.EMAIL;TYPE=work" → EMAIL
      const head = line.slice(0, colon).toUpperCase();
      const prop = head.split(';')[0].replace(/^[^.]*\./, '');
      const value = line.slice(colon + 1);
      if (prop === 'FN') name = unescapeText(value);
      else if (prop === 'N') n = splitUnescaped(value, ';').map(unescapeText).slice(0, 2).reverse().filter(Boolean).join(' ');
      else if (prop === 'ORG') org = unescapeText(splitUnescaped(value, ';')[0] ?? '');
      else if (prop === 'BDAY') birthday = parseBday(value, head.split(';').slice(1).join(';')) ?? birthday;
      else if (prop === 'KIND' || prop === 'X-ADDRESSBOOKSERVER-KIND') kind = value.trim().toLowerCase();
      else if (prop === 'EMAIL') {
        const email = unescapeText(value).replace(/^mailto:/i, '');
        if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !emails.includes(email)) emails.push(email);
      } else if (prop === 'ADR') {
        const formatted = formatAdr(value);
        if (formatted && !addresses.includes(formatted)) addresses.push(formatted);
      }
    }
    if (kind === 'group') continue;
    const display = name || n || org || emails[0] || '';
    if (!display || (!emails.length && !addresses.length && !birthday)) continue;
    out.push({ name: display, emails, addresses, ...(org && org !== display ? { org } : {}), ...(birthday ? { birthday } : {}) });
  }
  return out;
}

// ---- CardDAV ----

function basicAuth(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

const decodeCodePoint = (raw: string, radix: number, fallback: string) => {
  const cp = parseInt(raw, radix);
  return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : fallback;
};

const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#13;/g, '\r')
    .replace(/&#10;/g, '\n')
    .replace(/&#x([0-9a-fA-F]+);/g, (m, hex) => decodeCodePoint(hex, 16, m))
    .replace(/&#(\d+);/g, (m, d) => decodeCodePoint(d, 10, m))
    .replace(/&amp;/g, '&');

/** Reads XML element text, preserving literal CDATA sections without entity-decoding them. */
function readXmlText(raw: string): string {
  if (!raw.includes('<![CDATA[')) return decodeXml(raw);
  return raw
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
    .map((part) => (part.startsWith('<![CDATA[') && part.endsWith(']]>') ? part.slice(9, -3) : decodeXml(part)))
    .join('');
}

/** The account the contacts come with: the Fastmail one (server-managed in the browser, the phone's own on Android). */
export function contactsAccount(accounts: Account[] = useData.getState().accounts): Account | undefined {
  return accounts.find((a) => a.managed) ?? accounts.find((a) => a.kind === 'caldav' && /(^|\.)fastmail\.com$/i.test(hostOf(a.serverUrl)));
}

function hostOf(url: string | undefined): string {
  try {
    return url ? new URL(url).hostname : '';
  } catch {
    return '';
  }
}

const sourceOf = (account: Account, origin: string) => JSON.stringify([account.id, account.username ?? '', origin]);
const accountOf = (seen: Seen): unknown => (JSON.parse(seen.source) as unknown[])[0];

/** Downloads every address book of the account. */
export async function fetchContacts(account: Account, origin = DEFAULT_CARDDAV): Promise<Contact[]> {
  return (await syncContacts(account, origin)).contacts ?? [];
}

/**
 * As above; with what the last download saw (`seen`) one request is enough to find that nothing
 * changed since, and then there are no `contacts` in the answer.
 */
async function syncContacts(account: Account, origin: string, seen?: Seen): Promise<{ contacts?: Contact[]; seen: Seen }> {
  const transport = transportFor(account.useProxy);
  const user = account.username ?? '';
  const auth = basicAuth(user, account.managed ? '' : (account.password ?? ''));
  const propfind = async (url: string, prop: string, depth: '0' | '1') => {
    const res = await transport({
      method: 'PROPFIND',
      url,
      headers: { Authorization: auth, Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' },
      body: `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/"><d:prop>${prop}</d:prop></d:propfind>`,
    });
    if (res.status === 401) throw new Error('Fastmail refused the login for contacts (does the app password include contacts?)');
    if (res.status >= 400 || res.status < 200 || res.status >= 300) throw new Error(`Fastmail answered ${res.status} for the contacts`);
    return res.body;
  };
  const hrefIn = (xml: string, element: string) => {
    const m = new RegExp(`<(?:\\w+:)?${element}[^>]*>\\s*<(?:\\w+:)?href>([^<]+)</`).exec(xml);
    return m ? decodeXml(m[1]) : undefined;
  };
  // Discovered, not built: Fastmail spells the login differently in its paths
  // (an underscore for the dot), and a guessed address gets a broken redirect.
  const root = `${origin}/dav/`;
  // The login goes with every request: an address the server names must stay on the server it was asked of.
  const rootOrigin = new URL(root).origin;
  const onServer = (href: string, base: string): string => {
    const url = new URL(href, base);
    if (url.origin !== rootOrigin) throw new Error('Fastmail pointed the contacts at another server; not following it');
    return url.toString();
  };
  const findHome = async () => {
    const principal = hrefIn(await propfind(root, '<d:current-user-principal/>', '0'), 'current-user-principal');
    if (!principal) throw new Error('Fastmail did not say where the contacts are');
    const homeHref = hrefIn(await propfind(onServer(principal, root), '<card:addressbook-home-set/>', '0'), 'addressbook-home-set');
    if (!homeHref) throw new Error('Fastmail did not say where the address books are');
    return onServer(homeHref, root);
  };
  /** The address books of `home`, each with the server's mark of its state (when it has one). */
  const booksIn = async (home: string) => {
    const books: { url: string; ctag?: string }[] = [];
    for (const block of (await propfind(home, '<d:resourcetype/><cs:getctag/>', '1')).split(/<(?:\w+:)?response[\s>]/).slice(1)) {
      // An address book by its resource type, not by a word in its path.
      if (!/<(?:\w+:)?addressbook(?:\s[^>]*)?\/?>/i.test(block)) continue;
      const href = /<(?:\w+:)?href>([^<]+)<\/(?:\w+:)?href>/.exec(block)?.[1];
      const ctag = /<(?:\w+:)?getctag(?:\s[^>]*)?>([^<]+)</.exec(block)?.[1].trim();
      if (href) books.push({ url: onServer(decodeXml(href), home), ctag });
    }
    return books;
  };
  const source = sourceOf(account, origin);
  let home = seen?.source === source ? seen.home : undefined;
  // Moved, or not there any more: looked for again, from the start.
  let books = home ? await booksIn(home).catch(() => []) : [];
  if (!home || !books.length) {
    home = await findHome();
    books = await booksIn(home);
  }
  // Asked before the cards: a change made in between only costs another download the next time.
  const mark = books.length && books.every((b) => b.ctag) ? JSON.stringify(books.map((b) => [b.url, b.ctag])) : undefined;
  const now: Seen = { source, home, mark };
  if (mark && seen?.source === source && seen.mark === mark) return { seen: now };
  const contacts: Contact[] = [];
  for (const { url: book } of books) {
    const res = await transport({
      method: 'REPORT',
      url: book,
      headers: { Authorization: auth, Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      body: '<?xml version="1.0" encoding="utf-8"?><card:addressbook-query xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav"><d:prop><card:address-data/></d:prop></card:addressbook-query>',
    });
    // Not "no contacts": the copy kept on the device must not be replaced by nothing because a server had a bad moment.
    if (res.status < 200 || res.status >= 300) throw new Error(`Fastmail answered ${res.status} for the contacts`);
    for (const m of res.body.matchAll(/<(?:\w+:)?address-data[^>]*>([\s\S]*?)<\/(?:\w+:)?address-data>/g)) {
      contacts.push(...parseVCards(readXmlText(m[1])));
      if (contacts.length >= MAX_CONTACTS) break;
    }
    if (contacts.length >= MAX_CONTACTS) break;
  }
  return { contacts: contacts.slice(0, MAX_CONTACTS), seen: now };
}

let loading: Promise<void> | null = null;
let loadingForced = false;

/** Reads the cached copy, then refreshes it when it is older than `maxAge` (6 hours) or `force`. Never rejects. */
export function loadContacts(force = false, maxAge = REFRESH_MS): Promise<void> {
  if (loading) {
    if (force && !loadingForced) return loading.then(() => loadContacts(true, maxAge));
    return loading;
  }
  loadingForced = force;
  loading = (async () => {
    try {
      if (!useContacts.getState().loaded) {
        const cached = await loadValue<{ contacts: Contact[]; fetchedAt: number; v?: number; seen?: Seen }>(CACHE_KEY);
        // A copy from before birthdays were kept is used, but fetched again at once.
        useContacts.setState({ contacts: Array.isArray(cached?.contacts) ? cached.contacts : [], fetchedAt: cached?.v === CACHE_VERSION ? (cached.fetchedAt ?? 0) : 0, seen: cached?.v === CACHE_VERSION ? cached.seen : undefined, loaded: true });
      }
      const account = contactsAccount();
      const kept = useContacts.getState().seen;
      // Those of another account (one removed since) are not this one's.
      if (account && kept && accountOf(kept) !== account.id) useContacts.setState({ contacts: [], fetchedAt: 0, seen: undefined });
      const { fetchedAt, contacts: had, seen } = useContacts.getState();
      // An empty copy (a first try that failed half-way) is tried again sooner.
      if (!force && Date.now() - fetchedAt < (had.length ? maxAge : 2 * 60 * 1000)) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (!account) return;
      let origin = DEFAULT_CARDDAV;
      if (daybookMode().enabled && !daybookMode().offline) {
        origin = await daybookApi
          .fastmail()
          .then((s) => (s as { carddavOrigin?: string }).carddavOrigin ?? DEFAULT_CARDDAV)
          .catch(() => DEFAULT_CARDDAV);
      }
      // Asked for by hand, everything is downloaded, whatever the server says of its state.
      const fresh = await syncContacts(account, origin, !force && had.length ? seen : undefined);
      if (contactsAccount()?.id !== account.id) return;
      const at = Date.now();
      const contacts = fresh.contacts ?? had;
      useContacts.setState({ contacts, fetchedAt: at, seen: fresh.seen, loaded: true });
      await saveValue(CACHE_KEY, { contacts, fetchedAt: at, v: CACHE_VERSION, seen: fresh.seen });
    } catch (err) {
      console.warn('Contacts not refreshed', err instanceof Error ? err.message : err);
    }
  })().finally(() => {
    loading = null;
    loadingForced = false;
  });
  return loading;
}

// Removing the Fastmail account takes its contacts (and with them the birthdays calendar's source) off the device too.
onAccountRemoved(() => {
  if (contactsAccount()) return void loadContacts();
  useContacts.setState({ contacts: [], fetchedAt: 0, seen: undefined });
  void saveValue(CACHE_KEY, { contacts: [], fetchedAt: 0, v: CACHE_VERSION }).catch(() => {});
});

// ---- Suggestions ----

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

/** How well `text` matches `query`: 0 none, higher better (a word start beats the middle). */
export function matchScore(text: string, query: string): number {
  const t = norm(text);
  const q = norm(query.trim());
  if (!q) return 0;
  if (t.startsWith(q)) return 3;
  if (t.split(/[\s,.@-]+/).some((w) => w.startsWith(q))) return 2;
  return t.includes(q) ? 1 : 0;
}

export interface PersonSuggestion {
  name: string;
  email: string;
}

export function suggestPeople(query: string, contacts: Contact[] = useContacts.getState().contacts, exclude: string[] = [], limit = 6): PersonSuggestion[] {
  if (query.trim().length < 1) return [];
  const taken = new Set(exclude.map((e) => e.toLowerCase()));
  const scored: { s: PersonSuggestion; score: number }[] = [];
  for (const c of contacts) {
    for (const email of c.emails) {
      if (taken.has(email.toLowerCase())) continue;
      const score = Math.max(matchScore(c.name, query) + 1, matchScore(email, query));
      if (score > 0 && (matchScore(c.name, query) || matchScore(email, query))) scored.push({ s: { name: c.name, email }, score });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name))
    .slice(0, limit)
    .map((x) => x.s);
}

export interface PlaceSuggestion {
  /** What goes into the Where field: a full address a map app can drive to. */
  value: string;
  /** The first line shown: a name (a contact, a shop) or the address. */
  title: string;
  /** The second line, if any. */
  detail?: string;
  source: 'history' | 'contact' | 'search';
}

let pastCache: { objects: unknown; places: { value: string; count: number }[] } | undefined;

/** Places used in events before, most used first. Read once per version of the data: the field asks at every key. */
export function pastLocations(): { value: string; count: number }[] {
  const { objects } = useData.getState();
  if (pastCache?.objects !== objects) pastCache = { objects, places: readPastLocations() };
  return pastCache.places;
}

function readPastLocations(): { value: string; count: number }[] {
  const counts = new Map<string, { value: string; count: number }>();
  for (const map of Object.values(useData.getState().objects)) {
    for (const obj of Object.values(map)) {
      if (!obj.data.includes('LOCATION')) continue;
      const unfolded = obj.data.replace(/\r?\n[ \t]/g, '');
      const m = /^LOCATION(?:;[^:\r\n]*)?:(.*)$/m.exec(unfolded);
      if (!m) continue;
      const value = unescapeText(m[1]);
      if (!value || value.length > 300 || /^https?:\/\//i.test(value)) continue;
      const key = norm(value);
      const found = counts.get(key);
      if (found) found.count += 1;
      else counts.set(key, { value, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count);
}

/** Suggestions on the device: places used before, then contacts' addresses. */
export function suggestLocalPlaces(query: string, contacts: Contact[] = useContacts.getState().contacts, history = pastLocations(), limit = 5): PlaceSuggestion[] {
  if (query.trim().length < 2) return [];
  const out: PlaceSuggestion[] = [];
  const seen = new Set<string>();
  for (const h of history) {
    if (out.length >= limit) break;
    // What is typed is not suggested back to itself.
    if (!matchScore(h.value, query) || seen.has(norm(h.value)) || norm(h.value) === norm(query)) continue;
    seen.add(norm(h.value));
    out.push({ value: h.value, title: h.value, source: 'history' });
  }
  for (const c of contacts) {
    for (const address of c.addresses) {
      if (out.length >= limit * 2) break;
      if (seen.has(norm(address)) || !(matchScore(c.name, query) || matchScore(address, query))) continue;
      seen.add(norm(address));
      out.push({ value: address, title: c.name, detail: address, source: 'contact' });
    }
  }
  return out.slice(0, limit + 3);
}
