// Accounts, calendars and calendar objects, plus the sync engine.
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { t } from '@/i18n';
import {
  backendFor,
  BackendError,
  isBackendError,
  PUT_BATCH,
  type AccountKind,
  type BackendErrorCode,
  type CalendarBackend,
  type ComponentType,
  type NewObject,
  type RemoteCalendar,
  type RemoteCalendarPatch,
  type RemoteObject,
  type RemoteObjectRef,
} from '@/lib/backend';
import { discoverCalDav } from '@/lib/backend/caldav';
import { dropCalendarAlarms } from '@/lib/calendarAlarms';
import { DEFAULT_CALENDAR_COLOR, DEFAULT_TASK_COLOR } from '@/lib/color';
import { assertHttpUrl, assertNoCredentials, DavHttpError, DirectFetchUnavailable, fetchFeedDirect, normalizeServerUrl, resolveRedirect, type DavResponseRaw, type Transport } from '@/lib/dav/transport';
import { holidaysIn } from '@/lib/holidays';
import { createEventIcs, type WriteOp } from '@/lib/ical/events';
import { clearParseCache, errorKind, parseObject, type RawObject } from '@/lib/ical/parse';
import { isWhatWasSent, saysTheSame } from '@/lib/ical/same';
import { splitIcsFile } from '@/lib/importExport';
import { isNative, transportFor } from '@/lib/platform';
import { readSecret, sealSecret, type SecretFailure } from '@/lib/secretBox';
import { deleteObjects, deleteObjectsWithPrefix, deleteSendingOf, loadObjects, saveObjects } from '@/lib/storage';
import { changeAccounts, tabIsCurrent } from '@/lib/tabs';
import { randomCalendarColor } from '@/theme/themes';
import { useApp } from './app';
import {
  afterUnanswered,
  entryForUrl,
  withoutChanges,
  fold,
  heldBy,
  loadOutbox,
  madeNow,
  newEntry,
  noteSending,
  notifyQueued,
  outboxEntries,
  outboxUnread,
  pendingFor,
  retryUnreadOutbox,
  sendingDone,
  setOutbox,
  takeCutOff,
  withLinks,
  type Links,
  type OutboxEntry,
} from './outbox';
import { useSettings } from './settings';
import { deviceStorage } from '@/daybook/device';

export type { AccountKind };

export interface Account {
  /** `local`, or a random id for CalDAV. */
  id: string;
  kind: AccountKind;
  name: string;
  serverUrl?: string;
  username?: string;
  /**
   * CalDAV password. Kept in memory; stored in clear only where an earlier
   * version left it so, until it can be wrapped into `passwordBox`.
   */
  password?: string;
  /** The password as wrapped by `secretBox`: the form that is stored. */
  passwordBox?: string;
  /**
   * Daybook: the Fastmail account whose login the server keeps. The browser
   * holds no password for it (an empty one); the proxy adds the server's.
   */
  managed?: boolean;
  /** Daybook: bumped when the server's Fastmail login changes, so a sync stopped by a refused login starts again. */
  managedRevision?: number;
  principalUrl?: string;
  homeUrl?: string;
  email?: string;
  useProxy: boolean;
  lastSync?: number;
  error?: string;
  /**
   * What kind of failure `error` is, for the status line and the automatic
   * sync (lib/autoSync.ts): 'auth' asks for the password again, 'network' is
   * a server out of reach. Unset when the last sync went through.
   */
  errorCode?: BackendErrorCode;
}

export interface Calendar {
  /** `${accountId}|${remoteId}` */
  id: string;
  accountId: string;
  /** The calendar's id on its backend: the collection URL for CalDAV. */
  remoteId?: string;
  /** Collection address; CalDAV calendars only. */
  url?: string;
  name: string;
  color: string;
  description?: string;
  components: ComponentType[];
  readOnly: boolean;
  visible: boolean;
  ctag?: string;
  syncToken?: string;
  order: number;
  /** Read-only ICS/webcal feed this calendar mirrors. */
  subscriptionUrl?: string;
  lastFetched?: number;
  /** Why its feed could not be fetched since then; gone with the next fetch that works. */
  fetchError?: string;
  /** Country whose public holidays this read-only calendar is generated from. */
  holidayCountry?: string;
  /** The year the holidays were generated for. */
  holidayVersion?: string;
  /** Daybook: a read-only calendar generated from the birthdays of the contacts (src/daybook/birthdays.ts). */
  birthdays?: boolean;
  /** What the birthdays were generated from (language, year, contacts), to know when to generate them again. */
  birthdaysVersion?: string;
}

export interface NewCalDavAccount {
  name?: string;
  serverUrl: string;
  username: string;
  password: string;
  useProxy: boolean;
  /** Daybook: the server keeps the login (see `Account.managed`). */
  managed?: boolean;
}

export interface NewCalendar {
  name: string;
  color: string;
  components: ComponentType[];
  description?: string;
  visible?: boolean;
  order?: number;
}

export interface ImportOptions {
  /** `done` of `total` items are stored. */
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/**
 * Thrown by `importObjects` when it stops early. What was stored before the
 * failure stays stored; `imported` says how much that is.
 */
export class ImportError extends Error {
  imported: number;
  total: number;
  constructor(cause: unknown, imported: number, total: number) {
    super(errorText(cause), { cause });
    this.name = 'ImportError';
    this.imported = imported;
    this.total = total;
  }
}

type ObjectMap = Record<string, RawObject>;

interface PersistedData {
  accounts: Account[];
  calendars: Calendar[];
}

interface DataState extends PersistedData {
  hydrated: boolean;
  objects: Record<string, ObjectMap>;
  syncing: Record<string, boolean>;
  /** Incremented on every object change; used as a cheap memo key. */
  revision: number;

  /** Loads what is stored on the device. Safe to call more than once. */
  init: () => Promise<void>;
  /** Gives the local account a calendar and a task list unless it has them. */
  setupLocalDefaults: () => Promise<void>;
  addCalDavAccount: (input: NewCalDavAccount) => Promise<Account>;
  updateAccount: (id: string, patch: Partial<Omit<Account, 'id' | 'kind' | 'password' | 'passwordBox'>>) => void;
  setAccountPassword: (id: string, password: string) => Promise<void>;
  removeAccount: (id: string) => Promise<void>;
  /**
   * Brings the account's calendars up to date. `full` lists every calendar
   * in whole instead of asking for changes since the last sync, so nothing
   * rests on what earlier answers said (a move checks its copy this way).
   */
  syncAccount: (id: string, options?: { full?: boolean }) => Promise<void>;
  syncAll: () => Promise<void>;
  setCalendarVisible: (id: string, visible: boolean) => void;
  /** Shows the calendars `shown` picks and hides the others. */
  showCalendars: (shown: (cal: Calendar) => boolean) => void;
  updateCalendar: (id: string, patch: Partial<Pick<Calendar, 'name' | 'color' | 'description' | 'visible' | 'order'>>) => Promise<void>;
  createCalendar: (accountId: string, input: NewCalendar) => Promise<Calendar>;
  deleteCalendar: (id: string) => Promise<void>;
  /**
   * Applies writes in order; resolves to the URL each op touched. When one
   * fails, the ones before it are taken back as far as that is possible.
   */
  applyOps: (ops: WriteOp[]) => Promise<string[]>;
  moveObject: (url: string, targetCalendarId: string, data: string, uid: string) => Promise<void>;
  /** Stores many objects; one whose UID the calendar already has replaces it. Resolves to the number stored. */
  importObjects: (calendarId: string, items: NewObject[], options?: ImportOptions) => Promise<number>;
  addSubscription: (input: { url: string; name: string; color: string }) => Promise<Calendar>;
  refreshSubscription: (calendarId: string, force?: boolean) => Promise<void>;
  addHolidayCalendar: (input: { country: string; name: string; color: string }) => Calendar;
  /** Regenerates holiday calendars when the year or the language has changed. */
  refreshHolidayCalendars: () => void;
  /** Daybook: adds the read-only birthdays calendar (filled by src/daybook/birthdays.ts). */
  addBirthdayCalendar: (input: { name: string; color: string }) => Calendar;
  /** Daybook: replaces the objects of the birthdays calendar, locally only; nothing is sent to a server. */
  setBirthdayObjects: (calendarId: string, objects: Record<string, RawObject>, version: string) => void;
  /**
   * Daybook: settles a change the server took a different turn on. `mine`
   * sends this device's version over the server's, `theirs` drops it for the
   * server's, `both` keeps the server's and saves this one as a new item.
   */
  resolveConflict: (entryId: string, choice: 'mine' | 'theirs' | 'both') => Promise<void>;
  /** Daybook: a change the server refused is tried again with the next sync. */
  retryChange: (entryId: string) => Promise<void>;
  /** Daybook: drops a change still waiting (refused or in conflict) and shows the server's version again. */
  discardChange: (entryId: string) => Promise<void>;
}

export const LOCAL_ACCOUNT_ID = 'local';

/** Version of what is stored under `calendar.data`; `migrateData` brings older states up to it. */
export const DATA_VERSION = 2;

/** Whether two calendars are the same in everything (a list of kinds by what is in it; missing is the same as undefined). */
function sameCalendar(a: Calendar, b: Calendar): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof Calendar>;
  return [...keys].every((k) => a[k] === b[k] || (k === 'components' && a.components.join() === b.components.join()));
}

/** Whether two versions of a calendar hold the same items with the same text. */
function sameObjects(a: ObjectMap | undefined, b: ObjectMap): boolean {
  if (!a) return false;
  const urls = Object.keys(b);
  return urls.length === Object.keys(a).length && urls.every((url) => a[url]?.data === b[url].data);
}

function calendarId(accountId: string, remoteId: string) {
  return `${accountId}|${remoteId}`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The kind of a failure, as an account keeps it next to its text. */
function errorCodeOf(err: unknown): BackendErrorCode {
  return isBackendError(err) ? err.code : 'other';
}

/**
 * A server-side calendar did not take a change that the device shows already
 * (its visibility or its place in the list). `retry` sends it again.
 */
export interface CalendarPatchFailure {
  calendar: Calendar;
  patch: RemoteCalendarPatch;
  error: unknown;
  retry: () => void;
}

const patchFailureListeners = new Set<(failure: CalendarPatchFailure) => void>();

/**
 * Calls `listener` whenever a calendar's server refused or missed a change
 * of its visibility or order. The interface registers this (to say so with a
 * "Try again"); the store itself shows nothing. Returns a function that stops
 * listening.
 */
export function onCalendarPatchFailure(listener: (failure: CalendarPatchFailure) => void): () => void {
  patchFailureListeners.add(listener);
  return () => void patchFailureListeners.delete(listener);
}

function reportPatchFailure(failure: CalendarPatchFailure): void {
  for (const listener of [...patchFailureListeners]) {
    try {
      listener(failure);
    } catch {
      // A listener's failure is not the store's.
    }
  }
}

// Text a server sends is stored in localStorage, which holds a few MiB for
// the whole app; one oversized property must not be able to fill it.
const MAX_NAME = 200;
const MAX_DESCRIPTION = 2000;
const MAX_ERROR = 2000;
/** Addresses and sync cursors are used as they are or not at all: a cut one would be wrong. */
const MAX_KEY = 4096;

const clip = <T extends string | undefined>(text: T, max: number): T =>
  typeof text === 'string' && text.length > max ? (`${text.slice(0, max - 1)}…` as T) : text;
const keyOrNothing = (key: string | undefined) => (key && key.length <= MAX_KEY ? key : undefined);

/**
 * localStorage that cannot throw. zustand writes it inside every `set`, after
 * memory has changed, so a full storage would make each later store action
 * fail half-way; this way only the copy on disk falls behind. A tab whose
 * accounts are out of date writes nothing (`tabIsCurrent`).
 */
const dataStorage = createJSONStorage<PersistedData>(() => {
  // Daybook: sessionStorage for a "not my device" sign-in.
  const storage = deviceStorage();
  return {
    getItem: (name) => storage.getItem(name),
    setItem: (name, value) => {
      if (!tabIsCurrent()) return;
      try {
        storage.setItem(name, value);
      } catch (err) {
        console.warn('Could not save calendar.data', err);
      }
    },
    removeItem: (name) => {
      if (tabIsCurrent()) storage.removeItem(name);
    },
  };
});

/** Read-only calendars the app fills itself: feeds and generated holidays. */
export function isGeneratedCalendar(cal: Calendar): boolean {
  return !!(cal.subscriptionUrl || cal.holidayCountry || cal.birthdays);
}

/** The UID of a stored object, if it has one that can be read. */
export function uidOf(raw: RawObject): string | undefined {
  const parsed = parseObject(raw);
  // Objects without a UID are given their URL as one; that is not a UID to copy.
  return parsed && parsed.uid !== raw.url ? parsed.uid : undefined;
}

const serverWriteListeners = new Set<(calendarId: string) => void>();

/**
 * Daybook: calls `listener` after the server confirmed a change of an item
 * (sent at once or later from the outbox), e.g. to refresh the copy in the
 * phone's calendar. Returns a function that stops listening.
 */
export function onServerWrite(listener: (calendarId: string) => void): () => void {
  serverWriteListeners.add(listener);
  return () => void serverWriteListeners.delete(listener);
}

function notifyServerWrite(calendarId: string) {
  for (const listener of [...serverWriteListeners]) {
    try {
      listener(calendarId);
    } catch {
      /* a listener's failure is not the write's */
    }
  }
}

const removalListeners = new Set<(accountId: string) => void>();

/**
 * Runs `listener` with the id of every account `removeAccount` removes, so
 * what other modules keep about it goes with it (the migration journal), without
 * this store importing them. Returns the way to stop.
 */
export function onAccountRemoved(listener: (accountId: string) => void): () => void {
  removalListeners.add(listener);
  return () => removalListeners.delete(listener);
}

/**
 * A CalDAV account stored with the address as typed without a scheme
 * ("posteo.de:8443/"), which discovery read as https: stored that way.
 */
function withSchemeAdded(a: Account): Account {
  if (a.kind !== 'caldav' || typeof a.serverUrl !== 'string' || a.serverUrl.includes('://')) return a;
  try {
    return { ...a, serverUrl: assertHttpUrl(`https://${a.serverUrl.trim()}`) };
  } catch {
    return a;
  }
}

/**
 * Brings a stored state up to date. Zustand throws the state away when the
 * version changes and there is no such function, which would lose every
 * account, so each bump of `DATA_VERSION` gets a step here.
 */
export function migrateData(state: unknown, version: number): PersistedData {
  const s = (state ?? {}) as Partial<PersistedData>;
  // Entries without the fields everything relies on are left out: one of
  // them would otherwise stop every start at the loading screen.
  const entry = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
  const accounts = (Array.isArray(s.accounts) ? s.accounts : [])
    .filter((a) => entry(a) && typeof a.id === 'string' && typeof a.kind === 'string')
    .map(withSchemeAdded);
  let calendars = (Array.isArray(s.calendars) ? s.calendars : []).filter(
    (c) => entry(c) && typeof c.id === 'string' && typeof c.accountId === 'string' && Array.isArray(c.components),
  );
  // v2: calendars name their id on the backend instead of implying it by a URL.
  if (version < 2) {
    calendars = calendars.map((c) => (c.remoteId ? c : { ...c, remoteId: c.url ?? c.id.slice(c.accountId.length + 1) }));
  }
  return { accounts, calendars };
}

/**
 * Accounts whose password, entered in this session, could not be wrapped
 * (this browser cannot keep the key): it stays in memory and is asked for
 * again after the session, never stored in clear.
 */
const unwrapped = new Set<string>();

/** Whether the account's password is kept in memory only, as it could not be wrapped (`unwrapped`). */
export function passwordInMemoryOnly(accountId: string): boolean {
  return unwrapped.has(accountId);
}

/** Notes whether wrapping an account's password worked; returns the box. */
function noteWrapped(id: string, box: string | null): string | undefined {
  if (box) unwrapped.delete(id);
  else unwrapped.add(id);
  return box ?? undefined;
}

/**
 * What of an account goes to localStorage: no clear password once it is
 * wrapped or when a new one could not be. A clear one an earlier version stored stays as it was until it can be
 * wrapped (`unlockPasswords`), so no account loses its password to an update.
 */
function storedAccount(a: Account): Account {
  if (!a.passwordBox && !unwrapped.has(a.id)) return a;
  const { password: _clear, ...rest } = a;
  return rest;
}

function localAccount(): Account {
  return { id: LOCAL_ACCOUNT_ID, kind: 'local', name: 'On this device', useProxy: false };
}

function defaultCalendar(slot: 'personal' | 'tasks', taken: Calendar[]): Calendar {
  const tasks = slot === 'tasks';
  // The well-known id, unless something else already sits there.
  const remoteId = taken.some((c) => c.id === calendarId(LOCAL_ACCOUNT_ID, slot)) ? crypto.randomUUID() : slot;
  return {
    id: calendarId(LOCAL_ACCOUNT_ID, remoteId),
    accountId: LOCAL_ACCOUNT_ID,
    remoteId,
    name: tasks ? t('data.myTasks') : t('data.myCalendar'),
    color: tasks ? DEFAULT_TASK_COLOR : DEFAULT_CALENDAR_COLOR,
    components: [tasks ? 'VTODO' : 'VEVENT'],
    readOnly: false,
    visible: true,
    order: tasks ? 1 : 0,
  };
}

const HOLIDAY_YEARS_BACK = 1;
const HOLIDAY_YEARS_AHEAD = 5;

/** What the holiday events were generated for: the year. */
function holidayVersion(): string {
  return String(new Date().getFullYear());
}

/** All-day events for a holiday calendar, a few years around the current one. */
function holidayObjects(cal: Calendar): ObjectMap {
  const year = new Date().getFullYear();
  const map: ObjectMap = {};
  for (let y = year - HOLIDAY_YEARS_BACK; y <= year + HOLIDAY_YEARS_AHEAD; y++) {
    holidaysIn(cal.holidayCountry!, y).forEach((h, i) => {
      const url = `holiday://${cal.id}/${y}-${i}`;
      const data = createEventIcs({
        uid: `holiday-${cal.holidayCountry}-${y}-${i}@daybook.ncbudd.org`,
        title: h.name,
        description: '',
        location: '',
        start: h.date,
        end: new Date(h.date.getFullYear(), h.date.getMonth(), h.date.getDate() + 1),
        allDay: true,
        timezone: 'floating',
        alarms: [],
        busy: false,
        attendees: [],
        categories: [],
      });
      map[url] = { url, etag: String(data.length), calendarId: cal.id, data };
    });
  }
  return map;
}

const syncLocks = new Map<string, Promise<void>>();
/** Bumped when an account is removed, so a sync still running for it commits nothing. */
const epochs = new Map<string, number>();
/** URLs with a write on its way to the backend; a sync leaves them alone. */
const writing = new Map<string, number>();
/**
 * Daybook: writes on their way straight to a server, by URL: what was there
 * before. Until one is answered, the copy on disk keeps the item as it was
 * (`storeObjects`): an app stopped before that would show a change as saved
 * from then on that no server ever got. The change itself is noted on disk as
 * one that may still have to be sent (`noteSending`).
 */
const unconfirmed = new Map<string, { calendarId: string; previous?: RawObject }>();
/** Daybook: ids of outbox entries being sent right now. */
const sendingEntries = new Set<string>();
/** Daybook: a sync asked for shortly, per account, for a change that waited behind a write on its way. */
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Calendars with a visibility or order change on its way; what the backend lists meanwhile is older. */
const patching = new Map<string, number>();
/** Calendars being renamed, recoloured or deleted on the server: a listing from meanwhile may be older. */
const editing = new Map<string, number>();
/** When each calendar's last such change was done, on `editClock`; a listing asked for before that is older. */
const lastEdit = new Map<string, number>();
let editClock = 0;
/** Local calendars whose stored objects could not be read: writing would replace what is there with less. */
const unreadable = new Set<string>();
/** Per account, the calendars its last sync could not bring up to date. */
const stale = new Map<string, Set<string>>();
let initializing: Promise<void> | undefined;
/**
 * Where items wait that a move took out of their calendar and could not put
 * anywhere yet (see `moveObject`). A key of the objects store, with no `|`,
 * so it is never taken for a calendar.
 */
const RESTORE_KEY = 'pending-restore';
let restoreQueue: Promise<unknown> = Promise.resolve();
/** Items a move is taking out of their calendar at this moment: it puts them back itself, a sync ending meanwhile does not. */
const moving = new Set<string>();
/**
 * Moves of an item whose own create is still on its way, by edit: its URL.
 * The copy waits for that. Ahead of it, a server with one UID per account
 * would take the copy and refuse the original, and the move would take back
 * the copy: the item would be gone.
 */
const movedEarly = new Map<string, string>();
const tooEarly = (links: Links) => !!links.gives?.some((edit) => writing.has(movedEarly.get(edit) ?? ''));
/**
 * New items given up after they were sent without an answer, while the server
 * could not be asked (a move discarded with no connection, say): should one
 * turn up there after all, it goes. `keeps`: the items it was made from, one
 * of which has to be there still. A key like RESTORE_KEY.
 */
const GIVEN_UP_KEY = 'pending-given-up';
type GivenUp = RawObject & { keeps: string[] };
let givenUpQueue: Promise<unknown> = Promise.resolve();

function hold(counts: Map<string, number>, key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function release(counts: Map<string, number>, key: string) {
  const left = (counts.get(key) ?? 1) - 1;
  if (left > 0) counts.set(key, left);
  else counts.delete(key);
}

/** Runs `run` for every item, at most `limit` at a time. `run` must not reject. */
async function pooled<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Requests in flight during an import into a backend without a bulk call. */
const IMPORT_CONCURRENCY = 4;
/** Items between two updates of the store in that case. */
const IMPORT_CHUNK = 24;

const SUBSCRIPTION_TTL = 15 * 60000;

export function normalizeFeedUrl(url: string): string {
  const trimmed = url.trim();
  if (/^webcals?:\/\//i.test(trimmed)) return trimmed.replace(/^webcal(s?):\/\//i, 'https://');
  return trimmed.includes('://') ? trimmed : `https://${trimmed}`;
}

/**
 * Feeds this tab fetched through the proxy after the browser could not fetch
 * them itself: tried that way first next time, so a feed whose server sends no
 * CORS headers is not downloaded twice every 15 minutes.
 */
const proxiedFeeds = new Set<string>();

/**
 * Whether the browser tries a feed itself before the proxy: an https feed
 * from the app's https page (a plain-http one would be blocked as mixed
 * content). The apps fetch everything natively, without the proxy, anyway.
 */
function directFeedFirst(url: string): boolean {
  return typeof location !== 'undefined' && location.protocol === 'https:' && url.startsWith('https:') && !isNative && !proxiedFeeds.has(url);
}

/**
 * Downloads an ICS feed (following redirects) and splits it into objects. In
 * the browser the feed is fetched directly first, so its address and contents
 * do not pass the app's server; only when that is impossible (the feed's
 * server sends no CORS headers, or cannot be reached from here) does the
 * proxy fetch it.
 */
async function fetchFeed(cal: Calendar): Promise<ObjectMap> {
  const url = assertHttpUrl(cal.subscriptionUrl!);
  if (directFeedFirst(url)) {
    try {
      return feedObjects(cal, await fetchFeedDirect(url));
    } catch (err) {
      if (!(err instanceof DirectFetchUnavailable)) throw err;
    }
    const objects = await fetchFeedThrough(transportFor(true), cal, url);
    proxiedFeeds.add(url);
    return objects;
  }
  return fetchFeedThrough(transportFor(true), cal, url);
}

async function fetchFeedThrough(transport: Transport, cal: Calendar, start: string): Promise<ObjectMap> {
  let url = start;
  for (let hop = 0; hop < 5; hop++) {
    const res = await transport({ method: 'GET', url, headers: { Accept: 'text/calendar, */*' } });
    if ([301, 302, 303, 307, 308].includes(res.status) && res.location) {
      url = resolveRedirect(url, res.location);
      continue;
    }
    return feedObjects(cal, res);
  }
  throw new Error(t('dav.http.redirects'));
}

function feedObjects(cal: Calendar, res: DavResponseRaw): ObjectMap {
  if (res.status >= 400) throw new DavHttpError(res.status, t('data.feedHttp', { status: res.status }), res.body);
  if (!res.body.includes('BEGIN:VCALENDAR')) throw new Error(t('data.feedNotIcs'));
  const map: ObjectMap = {};
  for (const item of splitIcsFile(res.body, { foreign: true })) {
    const objUrl = `sub://${cal.id}/${encodeURIComponent(item.uid)}`;
    map[objUrl] = { url: objUrl, etag: String(item.data.length), calendarId: cal.id, data: item.data };
  }
  return map;
}

type Change = { type: 'create' | 'update'; data: string; etag?: string } | { type: 'delete'; etag?: string };

/** An item on disk; `after`: written from here when its calendar had this cursor (`ahead`). */
type StoredObject = RawObject & { after?: string };

/** `moved`: for the delete that ends a move (OutboxEntry). */
type Op = WriteOp & Pick<OutboxEntry, 'moved'>;

interface Applied {
  calendarId: string;
  url: string;
  type: Change['type'];
  previous?: RawObject;
  /** Daybook: kept on the device to send later (store/outbox.ts). */
  queued?: boolean;
}

/**
 * Daybook: failures that a later try may get past (no connection, the server
 * or session out of reach, a refused login that will be fixed, a busy server).
 * A write that fails like this waits in the outbox instead of being taken back.
 */
const QUEUE_CODES: BackendErrorCode[] = ['network', 'auth', 'locked', 'rate-limit'];

/**
 * Daybook: a server that is busy or restarting, or an item locked for the
 * moment. That says nothing about whether the write was done (a gateway that
 * gave up waiting for the server behind it): it waits in the outbox too.
 */
const isBusy = (err: unknown) => err instanceof BackendError && err.status !== undefined && [423, 502, 503, 504].includes(err.status);

/** Daybook: the browser knows it has no connection; trying would only wait for a timeout. */
const knownOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

const TOP_COMPONENTS = new Set(['VEVENT', 'VTODO', 'VJOURNAL']);

/** Daybook: the same item with a UID of its own, for "keep both" (unfolded lines are fine for servers). */
export function withNewUid(data: string, uid: string): string {
  const eol = data.includes('\r\n') ? '\r\n' : '\n';
  const unfolded = data.replace(/\r?\n[ \t]/g, '');
  const stack: string[] = [];
  return unfolded
    .split(/\r?\n/)
    .map((line) => {
      const upper = line.toUpperCase();
      if (upper.startsWith('BEGIN:')) {
        stack.push(upper.slice(6).trim());
        return line;
      }
      if (upper.startsWith('END:')) {
        stack.pop();
        return line;
      }
      const top = stack[stack.length - 1];
      const inTop = !!top && TOP_COMPONENTS.has(top) && (stack.length === 1 || (stack.length === 2 && stack[0] === 'VCALENDAR'));
      if (inTop && /^UID(?:;[^:]*)?:/i.test(line)) return `UID:${uid}`;
      return line;
    })
    .join(eol);
}

export const useData = create<DataState>()(
  persist(
    (set, get) => {
      const accountById = (id: string) => get().accounts.find((a) => a.id === id);
      const calendarById = (id: string) => get().calendars.find((c) => c.id === id);

      const patchAccount = (id: string, patch: Partial<Account>) => {
        // Errors quote what servers say.
        if (patch.error) patch = { ...patch, error: clip(patch.error, MAX_ERROR) };
        set((s) => ({ accounts: s.accounts.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));
      };

      const setObjects = (calId: string, map: ObjectMap) => {
        set((s) => ({ objects: { ...s.objects, [calId]: map }, revision: s.revision + 1 }));
      };

      /**
       * Items written from here since the cursor of their calendar was stored,
       * by calendar and URL, numbered as they were written. The cursor of some
       * servers (Radicale) is a fingerprint of what the calendar holds: undone
       * on another device, such a write leaves the calendar at the cursor known
       * here, and the server has nothing to tell. These are asked for, once
       * (syncCalendarObjects). On disk an item carries the cursor it was
       * written after, so it counts until that moves on; a deleted one is
       * known until the app is closed. `was`: its etag before that (null: not
       * there), when known; back at that, there is nothing to ask.
       */
      const ahead = new Map<string, Map<string, { n: number; was?: string | null }>>();
      let writes = 0;
      const wrote = (calId: string, url: string, was?: string | null) => {
        const items = ahead.get(calId) ?? new Map<string, { n: number; was?: string | null }>();
        const first = items.get(url);
        ahead.set(calId, items.set(url, { n: ++writes, was: first ? first.was : was }));
      };
      const cursorOf = (calId: string): string => JSON.stringify([calendarById(calId)?.ctag, calendarById(calId)?.syncToken]);

      /** Writes a calendar's objects as they are now to IndexedDB; rejects when that fails. */
      const storeObjects = (calId: string): Promise<void> => {
        const map = get().objects[calId];
        if (!map) return Promise.resolve();
        const asWas = [...unconfirmed].filter(([, u]) => u.calendarId === calId);
        const written = [...(ahead.get(calId)?.keys() ?? [])].filter((url) => map[url]);
        if (!asWas.length && !written.length) return saveObjects(calId, Object.values(map));
        const known: Record<string, StoredObject> = { ...map };
        for (const url of written) known[url] = { ...map[url], after: cursorOf(calId) };
        for (const [url, { previous }] of asWas) {
          if (previous) known[url] = previous;
          else delete known[url];
        }
        return saveObjects(calId, Object.values(known));
      };

      /** Calendars whose copy on disk is behind the one in memory: their sync cursor stays where it is until it is not. */
      const behindOnDisk = new Set<string>();

      /** Writes a copy of what a server has; false when that failed, which costs a download, nothing more (syncCalendarObjects). */
      const cacheNow = async (calId: string): Promise<boolean> => {
        try {
          await storeObjects(calId);
          behindOnDisk.delete(calId);
          return true;
        } catch (err) {
          behindOnDisk.add(calId);
          console.warn('IndexedDB write failed', err);
          return false;
        }
      };
      const cacheObjects = (calId: string) => void cacheNow(calId);

      const dropObjects = (ids: string[]) => {
        if (!ids.length) return;
        set((s) => {
          const objects = { ...s.objects };
          for (const id of ids) delete objects[id];
          return { objects, revision: s.revision + 1 };
        });
        for (const id of ids) {
          unreadable.delete(id);
          void deleteObjects(id);
        }
      };

      const findCalendarByObject = (url: string): Calendar | undefined => {
        const { objects, calendars } = get();
        const calId = Object.keys(objects).find((id) => objects[id][url]);
        return calendars.find((c) => c.id === calId);
      };

      /** True when the account's calendars live on a server, also while its backend cannot be used. */
      const isRemote = (account: Account | undefined): boolean => {
        if (!account) return false;
        try {
          return backendFor(account).remote;
        } catch {
          return true;
        }
      };

      /**
       * `listedFrom`: `editClock` when the listing was asked for. A calendar
       * renamed or deleted here since, or still being so, is as it is here:
       * the listing may predate the change, and would undo the name or bring
       * back the calendar.
       */
      const mergeRemoteCalendars = (account: Account, remote: RemoteCalendar[], listedFrom = editClock) => {
        const existing = get().calendars.filter((c) => c.accountId === account.id);
        const usable = remote.filter((rc) => keyOrNothing(rc.remoteId) && (rc.url === undefined || keyOrNothing(rc.url)));
        const newer = (id: string) => editing.has(id) || (lastEdit.get(id) ?? 0) > listedFrom;
        const merged: Calendar[] = usable.flatMap((rc, i) => {
          const id = calendarId(account.id, rc.remoteId);
          const prev = existing.find((c) => c.remoteId === rc.remoteId);
          if (newer(id) || rc.unavailable) return prev ? [prev] : [];
          // A change made here that is still on its way is newer than this listing.
          const mine = patching.has(id) ? prev : undefined;
          const listed = {
            id,
            accountId: account.id,
            remoteId: rc.remoteId,
            url: rc.url,
            name: clip(rc.displayName, MAX_NAME),
            color: rc.color ?? prev?.color ?? randomCalendarColor(),
            description: clip(rc.description, MAX_DESCRIPTION),
            components: rc.components,
            readOnly: rc.readOnly,
            visible: mine?.visible ?? rc.visible ?? prev?.visible ?? true,
            ctag: prev?.ctag,
            syncToken: prev?.syncToken,
            order: mine?.order ?? rc.order ?? prev?.order ?? 100 + i,
          } satisfies Calendar;
          return prev && sameCalendar(prev, listed) ? prev : listed;
        });
        // Daybook: a calendar the listing leaves out (deleted elsewhere, or a server's bad moment) stays while
        // changes of it wait here, conflicts and refused ones too: only the user may throw those away.
        // With the waiting changes unreadable it is not known which have any, so all stay.
        const unsent = new Set(outboxEntries().map((e) => e.calendarId));
        for (const c of existing) if ((unsent.has(c.id) || outboxUnread()) && !merged.some((m) => m.id === c.id)) merged.push(c);
        const removed = existing.filter((c) => !merged.some((m) => m.id === c.id));
        // Every poll lists the calendars. The same ones again are no change: a new list would
        // draw every view and work out every reminder and the widget anew, twice a minute.
        // Each keeps its place: with two accounts they would otherwise change places at every poll.
        const held = get().calendars;
        const list = held.flatMap((c) => (c.accountId === account.id ? merged.filter((m) => m.id === c.id) : [c]));
        list.push(...merged.filter((m) => !list.includes(m)));
        if (list.length !== held.length || list.some((c, i) => c !== held[i])) set({ calendars: list });
        const removedIds = removed.map((c) => c.id);
        dropObjects(removedIds);
        if (removedIds.length) {
          const gone = new Set(removedIds);
          for (const id of removedIds) clearParseCache(id, true);
          dropCalendarAlarms((calId) => gone.has(calId));
        }
        // The account's first calendars (it was just added): new items may go there now.
        if (!existing.length && merged.length) fillDefaultCalendars();
        return merged;
      };

      /** Resolves to whether the server could answer for every item: false means the calendar here may be incomplete. */
      const syncCalendarObjects = async (backend: CalendarBackend, cal: Calendar, remote: RemoteCalendar, alive: () => boolean, full: boolean, written: number): Promise<boolean> => {
        const snapshot = get().objects[cal.id] ?? {};
        // A full sync compares the whole listing with what is held, as if nothing were.
        const hasData = cal.id in get().objects && !full;
        // Written from here before the server was asked (`written`). Those with a change on its way or waiting are not looked at.
        const mine = new Map([...(ahead.get(cal.id) ?? [])].filter(([url, w]) => w.n <= written && !writing.has(url) && !entryForUrl(url)));
        const same = hasData && ((!!cal.ctag && cal.ctag === remote.ctag) || (!!cal.syncToken && cal.syncToken === remote.syncToken));
        /** Those the server says nothing about. */
        let unsaid = [...mine].flatMap(([url, { was }]) => (was === (snapshot[url]?.etag ?? null) ? [] : [url]));
        if (same && !unsaid.length) return true;

        /** What the server says it has, by URL; null: gone. */
        const said = new Map<string, string | null>();
        let changed: RemoteObjectRef[] = [];
        let deleted: string[] = [];
        let incremental = same;
        let token = remote.syncToken;

        if (!same && hasData && cal.syncToken) {
          try {
            const r = await backend.changesSince(remote.remoteId, cal.syncToken);
            if (r) {
              incremental = true;
              for (const url of r.deleted) said.set(url, null);
              for (const c of r.changed) said.set(c.url, c.etag);
              unsaid = unsaid.filter((url) => !said.has(url));
              changed = r.changed.filter((c) => c.unavailable || snapshot[c.url]?.etag !== c.etag);
              deleted = r.deleted.filter((u) => snapshot[u]);
              token = r.token ?? remote.syncToken;
            }
          } catch (err) {
            // A full listing would fail the same way.
            if (isBackendError(err, 'auth', 'locked', 'network', 'rate-limit')) throw err;
          }
        }
        if (!incremental) {
          const refs = await backend.listObjects(remote.remoteId);
          const seen = new Set(refs.map((r) => r.url));
          for (const url of ahead.get(cal.id)?.keys() ?? []) said.set(url, null);
          for (const r of refs) said.set(r.url, r.etag);
          unsaid = [];
          changed = refs.filter((r) => r.unavailable || snapshot[r.url]?.etag !== r.etag);
          deleted = Object.keys(snapshot).filter((u) => !seen.has(u));
        }
        // Daybook: items the server failed on are neither changed nor gone; the cursor stays, so the next sync asks again.
        let unavailable = changed.some((c) => c.unavailable);
        changed = changed.filter((c) => !c.unavailable);
        const wanted = [...changed.map((c) => c.url), ...unsaid];
        const answers = wanted.length ? await backend.getObjects(remote.remoteId, wanted) : [];
        const fetched = answers.filter((f) => !f.unavailable && !(unsaid.includes(f.url) && snapshot[f.url] && snapshot[f.url].etag === f.etag));
        if (answers.some((f) => f.unavailable)) unavailable = true;
        deleted.push(...unsaid.filter((url) => snapshot[url] && !answers.some((f) => f.url === url)));
        if (!alive()) return true;

        // Applied to the objects as they are now, not as they were when the
        // requests went out: anything written here in the meantime is newer
        // than what the server told us, and stays.
        const now = get().objects[cal.id] ?? {};
        const next: ObjectMap = { ...now };
        // Daybook: an item with a change waiting in the outbox is as it is here
        // until that change is sent or settled. One still to be sent keeps the
        // cursor where it is (the next sync looks again); a conflict or a
        // refused change does not hold up the rest of the calendar.
        const queued = new Map(outboxEntries().filter((e) => e.calendarId === cal.id).map((e) => [e.url, e.state]));
        const untouched = (url: string) => now[url] === snapshot[url] && !writing.has(url) && !queued.has(url);
        let raced = unavailable;
        // A conflict's server copy is kept as the server has it now: the
        // cursor moves past this change, and "keep theirs" shows that copy.
        const theirs = new Map<string, { etag: string; data: string } | null>();
        const skipped = new Set<string>();
        const skip = (url: string, server?: { etag: string; data: string } | null) => {
          skipped.add(url);
          const state = queued.get(url);
          if (state === 'conflict' && server !== undefined) theirs.set(url, server);
          if (state === 'conflict' || state === 'failed') return;
          raced = true;
        };
        for (const url of deleted) {
          if (untouched(url)) delete next[url];
          else skip(url, null);
        }
        const etags = new Map(changed.map((c) => [c.url, c.etag]));
        for (const f of fetched) {
          const etag = f.etag || etags.get(f.url) || '';
          if (untouched(f.url)) next[f.url] = { url: f.url, etag, calendarId: cal.id, data: f.data };
          else skip(f.url, { etag, data: f.data });
        }
        if (changed.length || deleted.length || fetched.length || !hasData) {
          setObjects(cal.id, next);
          behindOnDisk.add(cal.id);
        }
        // Looked at, or, written meanwhile, known to the server as it is here: not asked for again.
        for (const [url, w] of ahead.get(cal.id) ?? []) {
          const seen = mine.get(url) === w ? !unavailable && !skipped.has(url) : said.has(url) && said.get(url) === (get().objects[cal.id]?.[url]?.etag ?? null);
          if (seen) ahead.get(cal.id)!.delete(url);
        }
        // With the cursor where it was, the copy on disk still says that they are to be asked for.
        if (same) behindOnDisk.add(cal.id);
        // The cursor is kept at once (localStorage), the items only when IndexedDB has them. Moved on
        // before that, an app stopped in between (or a full disk) would never ask for those items again.
        const kept = !behindOnDisk.has(cal.id) || (await cacheNow(cal.id));
        if (!alive()) return true;
        for (const [url, server] of theirs) {
          const entry = outboxEntries().find((e) => e.calendarId === cal.id && e.url === url && e.state === 'conflict');
          if (entry) await replaceEntry(entry.id, { ...entry, server });
        }
        // Something was skipped: keep the old cursor so the next sync looks again.
        if (raced || !kept || same) return !unavailable;
        set((s) => ({
          calendars: s.calendars.map((c) => (c.id === cal.id ? { ...c, ctag: keyOrNothing(remote.ctag), syncToken: keyOrNothing(token) } : c)),
        }));
        return true;
      };

      /** Changes the list of items waiting to be put back; one change at a time. */
      const editRestores = (edit: (list: RawObject[]) => RawObject[]): Promise<void> => {
        const next = restoreQueue.then(async () => {
          const list = await loadObjects(RESTORE_KEY);
          // Unreadable is not empty: writing would lose what is there.
          if (!Array.isArray(list)) throw new Error(t('data.storageRead'));
          await saveObjects(RESTORE_KEY, edit(list)).catch((err) => {
            console.warn('IndexedDB write failed', err);
            throw new Error(t('data.storageWrite'));
          });
        });
        restoreQueue = next.catch(() => {});
        return next;
      };

      const editGivenUp = (edit: (list: GivenUp[]) => GivenUp[] | Promise<GivenUp[]>): Promise<void> => {
        const next = givenUpQueue.then(async () => {
          const list = (await loadObjects(GIVEN_UP_KEY)) as GivenUp[] | null;
          if (!Array.isArray(list)) throw new Error(t('data.storageRead'));
          const now = await edit(list);
          if (now.length || list.length) await saveObjects(GIVEN_UP_KEY, now);
        });
        givenUpQueue = next.catch(() => {});
        return next;
      };

      /**
       * After a sync of the account: a new item that was given up while the
       * server was out of reach goes, if it had arrived there. Not once it was
       * made again or changed, nor when what it was made from is gone: it may
       * be the only one then.
       */
      const removeGivenUp = (accountId: string) =>
        editGivenUp(async (list) => {
          const left: GivenUp[] = [];
          for (const item of list) {
            const cal = calendarById(item.calendarId);
            if (!item.calendarId.startsWith(`${accountId}|`)) {
              left.push(item);
              continue;
            }
            // Its calendar is gone, or the item was made again.
            if (!cal || entryForUrl(item.url)) continue;
            // This sync could not read the calendar, or one it was made from may be in: looked at again after the next.
            if (stale.get(accountId)?.size) {
              left.push(item);
              continue;
            }
            const objects = get().objects;
            const there = objects[cal.id]?.[item.url];
            if (!there || !saysTheSame(there.data, item.data)) continue;
            if (item.keeps.length && !item.keeps.some((url) => Object.values(objects).some((o) => o[url]))) continue;
            try {
              await writable(cal, 'data.calendarMissing').backend.deleteObject(item.url, there.etag || undefined);
              wrote(cal.id, item.url, there.etag);
              showServerVersion(cal.id, item.url, null);
              notifyServerWrite(cal.id);
            } catch (err) {
              if (!isBackendError(err, 'not-found')) left.push(item);
            }
          }
          return left;
        });

      const holds = (c: Calendar, uid: string | undefined) => !!uid && Object.values(get().objects[c.id] ?? {}).some((o) => uidOf(o) === uid);

      /**
       * After a sync of the account: what a move left nowhere goes back to
       * its calendar, unless it turned up in one after all (a write whose
       * answer was lost).
       */
      const putBack = async (accountId: string) => {
        const waiting = await loadObjects(RESTORE_KEY);
        for (const item of Array.isArray(waiting) ? waiting : []) {
          if (!item.calendarId?.startsWith(`${accountId}|`) || moving.has(item.url)) continue;
          const cal = calendarById(item.calendarId);
          const uid = uidOf(item);
          // A move only needs this for items with a UID; without one it could not be put back.
          if (!uid) continue;
          // A calendar that is gone took the item with it.
          if (cal && !get().calendars.some((c) => c.accountId === accountId && holds(c, uid))) {
            const to = writable(cal, 'data.calendarMissing');
            try {
              // Where it was: sent later, over one that was there all along, it is then the same item.
              await writeObject(to.cal, to.backend, item.url, { type: 'create', data: item.data });
            } catch (err) {
              // It is there after all; the next sync shows it.
              if (!isBackendError(err, 'conflict')) throw err;
            }
          }
          await editRestores((list) => list.filter((o) => o.url !== item.url));
        }
      };

      const runSync = async (accountId: string, full: boolean) => {
        // A password that could not be read at start may be readable now.
        if ((await openPassword(accountById(accountId))) === 'unavailable') {
          const err = new BackendError('locked', t('data.passwordUnavailable'));
          patchAccount(accountId, { error: err.message, errorCode: err.code });
          throw err;
        }
        const account = accountById(accountId);
        if (!account) return;
        const epoch = epochs.get(accountId) ?? 0;
        // The account may be removed (or removed and added again) while requests are out.
        const alive = () => (epochs.get(accountId) ?? 0) === epoch && !!accountById(accountId);
        let backend: CalendarBackend;
        try {
          backend = backendFor(account);
        } catch (err) {
          patchAccount(accountId, { error: errorText(err), errorCode: errorCodeOf(err) });
          throw err;
        }
        if (!backend.remote) return;
        set((s) => ({ syncing: { ...s.syncing, [accountId]: true } }));
        try {
          // Daybook: what waits in the outbox goes first; a failure that more
          // tries may get past ends the sync like any other (it is retried).
          await flushOutbox(accountId, backend, alive);
          if (!alive()) return;
          const listedFrom = editClock;
          const written = writes;
          const listed = await backend.listCalendars();
          if (!alive()) return;
          const remote = listed.filter((rc, i) => listed.findIndex((o) => o.remoteId === rc.remoteId) === i);
          const merged = mergeRemoteCalendars(account, remote, listedFrom);
          const errors: string[] = [];
          /** The kind of the first of those failures. */
          let errorCode: BackendErrorCode | undefined;
          const failed = new Set<string>();
          stale.set(accountId, failed);
          await Promise.all(
            merged.map(async (cal) => {
              const rc = remote.find((r) => r.remoteId === cal.remoteId);
              if (!rc || rc.unavailable) {
                // Not `failed` alone: the account says which calendar is behind, and why.
                if (!calendarById(cal.id)) return;
                failed.add(cal.id);
                errors.push(`${cal.name}: ${t(rc ? 'data.calendarUnavailable' : 'data.calendarGoneUnsent')}`);
                errorCode ??= 'other';
                return;
              }
              try {
                if (!(await syncCalendarObjects(backend, cal, rc, () => alive() && !!calendarById(cal.id), full, written))) {
                  // Counts as behind (`staleCalendars`): a move to another account must not delete it as fully copied.
                  failed.add(cal.id);
                  errors.push(`${cal.name}: ${t('data.itemsUnavailable')}`);
                  errorCode ??= 'other';
                }
              } catch (err) {
                failed.add(cal.id);
                if (isBackendError(err, 'auth', 'locked')) throw err;
                errors.push(`${cal.name}: ${errorText(err)}`);
                errorCode ??= errorCodeOf(err);
              }
            }),
          );
          if (alive()) patchAccount(accountId, { lastSync: Date.now(), error: errors.length ? errors.join('\n') : undefined, errorCode: errors.length ? errorCode : undefined });
          if (alive()) void putBack(accountId).catch((err) => console.warn('Could not put back moved items', errorKind(err)));
          if (alive()) await removeGivenUp(accountId).catch((err) => console.warn('Could not remove given up items yet', errorKind(err)));
        } catch (err) {
          if (alive()) patchAccount(accountId, { error: errorText(err), errorCode: errorCodeOf(err) });
          throw err;
        } finally {
          if (alive()) set((s) => ({ syncing: { ...s.syncing, [accountId]: false } }));
        }
      };

      /** A sync that is sure to have started after this call. */
      const syncAfresh = async (accountId: string) => {
        await syncLocks.get(accountId)?.catch(() => {});
        await get().syncAccount(accountId);
      };

      /** The calendar and its backend, for a write. A read-only calendar takes none. */
      const writable = (cal: Calendar | undefined, missing: 'data.calendarMissing' | 'data.itemMissing'): { cal: Calendar; backend: CalendarBackend } => {
        if (!cal) throw new Error(t(missing));
        if (cal.readOnly) throw new Error(t('data.readOnly', { name: cal.name }));
        const account = accountById(cal.accountId);
        if (!account) throw new Error(t('data.accountMissing'));
        const backend = backendFor(account);
        if (unreadable.has(cal.id)) throw new Error(t('data.storageRead'));
        return { cal, backend };
      };

      /**
       * One write, shown at once and taken back when the backend refuses it.
       * `noted`: its note as a change on its way, made with those of the whole
       * edit (`noteOps`), which clears it then when the write is refused.
       */
      const writeObject = async (cal: Calendar, backend: CalendarBackend, url: string, change: Change, links: Links = {}, noted?: OutboxEntry): Promise<Applied> => {
        const previous = get().objects[cal.id]?.[url];
        // The URL follows from the UID, so this is the same item a second time.
        if (change.type === 'create' && previous) throw new BackendError('conflict', t('data.itemExists'));

        const show = (obj: RawObject | undefined) => {
          if (!calendarById(cal.id)) return;
          const map = { ...get().objects[cal.id] };
          if (obj) map[url] = obj;
          else delete map[url];
          setObjects(cal.id, map);
        };

        // Made again: no longer given up.
        if (change.type === 'create') await editGivenUp((list) => list.filter((o) => o.url !== url)).catch(() => {});

        // Optimistic, and in memory only: what is not confirmed must not
        // survive a restart as if it were (unless it goes to the outbox below).
        show(change.type === 'delete' ? undefined : { url, etag: previous?.etag ?? '', calendarId: cal.id, data: change.data });
        // Daybook: while changes of this account wait, or with no connection
        // at all, this one waits too, behind them.
        const queueable = backend.remote && cal.accountId !== LOCAL_ACCOUNT_ID;
        // A write of the same item still on its way (an undo right after a save) waits behind it too,
        // instead of racing it to the server.
        // So does one held for a change that waits, or was refused already: the copy of a move must arrive first.
        const held = outboxEntries().some((e) => e.gives?.some((g) => links.awaits?.includes(g))) || tooEarly(links);
        if (queueable && (held || pendingFor(cal.accountId).length > 0 || entryForUrl(url) || writing.has(url) || knownOffline())) {
          return queueWrite(cal, url, change, previous, true, links, noted);
        }
        const note = noted ?? noteOf(cal, url, change, previous, links);
        hold(writing, url);
        if (queueable) {
          if (!noted) noteSending([note]);
          unconfirmed.set(url, { calendarId: cal.id, previous });
        }
        let released = false;
        const releaseWriting = () => {
          if (released) return;
          released = true;
          release(writing, url);
        };
        try {
          let saved: RemoteObject | null = null;
          if (change.type === 'delete') await backend.deleteObject(url, change.etag || undefined);
          else saved = await backend.putObject(cal, url, change.data, change.type, change.type === 'update' ? change.etag || undefined : undefined);
          unconfirmed.delete(url);
          if (backend.remote) wrote(cal.id, url, previous?.etag ?? null);
          const queued = entryForUrl(url);
          if (queued) {
            // A newer change of this item queued while the direct write was on its way:
            // keep its optimistic state and rebase the queued entry on what just landed.
            if (change.type === 'delete') {
              await replaceEntry(queued.id, queued.kind === 'delete' ? null : { ...queued, kind: 'create', etag: '' }, [note]);
            } else {
              await replaceEntry(queued.id, { ...queued, kind: queued.kind === 'delete' ? 'delete' : 'update', etag: saved?.etag ?? '', tried: undefined }, [note]);
            }
          } else {
            if (queueable) sendingDone([note]);
            // Stored but not readable back: what was sent stays on screen, without an etag, so the next sync fetches it.
            show(saved ? { url, etag: saved.etag, calendarId: cal.id, data: saved.data } : change.type === 'delete' ? undefined : { url, etag: '', calendarId: cal.id, data: change.data });
          }
          if (backend.remote) {
            cacheObjects(cal.id);
            notifyServerWrite(cal.id);
          } else {
            // For a local calendar this is the only copy: the write counts when it is on disk.
            await storeObjects(cal.id).catch((err) => {
              console.warn('IndexedDB write failed', err);
              throw new Error(t('data.storageWrite'));
            });
          }
          // Stored but not readable back; the next sync fetches it.
          if (change.type !== 'delete' && !saved) void get().syncAccount(cal.accountId).catch(() => {});
          withdrawn.delete(url);
        } catch (err) {
          unconfirmed.delete(url);
          // Daybook: out of reach, not refused: kept to send later.
          const queued = entryForUrl(url);
          // With its account removed meanwhile there is nowhere to send it later.
          if (queueable && accountById(cal.accountId) && (isBackendError(err, ...QUEUE_CODES) || isBusy(err))) {
            releaseWriting();
            if (queued) {
              // A newer change of this item is already queued behind this direct write.
              // Keep the newer change's data instead of folding the older write over it.
              // It may have arrived all the same: a delete is still sent, and what was sent is known when it turns up there.
              await replaceEntry(queued.id, afterUnanswered(queued, note), [note]);
              cacheObjects(cal.id);
              return { calendarId: cal.id, url, type: change.type, previous };
            }
            return queueWrite(cal, url, change, previous, false, links, note);
          }
          if (queueable && !noted) sendingDone([note]);
          if (queued) {
            if (change.type === 'create') {
              if (queued.kind === 'delete') await replaceEntry(queued.id, null);
              else if (isBackendError(err, 'conflict')) await replaceEntry(queued.id, { ...queued, state: 'conflict' });
              else await replaceEntry(queued.id, { ...queued, kind: 'create', etag: '' });
            }
          } else {
            show(previous);
            cacheObjects(cal.id);
          }
          if (isBackendError(err, 'conflict')) void get().syncAccount(cal.accountId).catch(() => {});
          throw err;
        } finally {
          releaseWriting();
        }
        return { calendarId: cal.id, url, type: change.type, previous };
      };

      /**
       * Whether `now`, the original of a move as another device left it, can go
       * along with the move of `was` unasked: the same item, without dates of
       * its own in a series and without guests, whom it would write to.
       */
      const goesAlong = (was: string, now: string): boolean => {
        const uid = (data: string) => uidOf({ url: '', etag: '', calendarId: '', data });
        return !!uid(was) && uid(was) === uid(now) && ![was, now].some((data) => /^(RECURRENCE-ID|ATTENDEE|ORGANIZER)[;:]/m.test(data));
      };

      /** Shows an item as the server has it now (`null`: gone there). */
      const showServerVersion = (calId: string, url: string, server: { etag: string; data: string } | null) => {
        if (!calendarById(calId)) return;
        const map = { ...get().objects[calId] };
        if (server) map[url] = { url, etag: server.etag, calendarId: calId, data: server.data };
        else delete map[url];
        setObjects(calId, map);
        cacheObjects(calId);
      };

      const replaceEntry = (id: string, next: OutboxEntry | null, answered?: OutboxEntry[]) =>
        setOutbox(next ? outboxEntries().map((e) => (e.id === id ? next : e)) : outboxEntries().filter((e) => e.id !== id), answered);

      /** A change as it waits in the outbox, or would if the app were stopped before it is answered (`noteSending`). */
      const noteOf = (cal: Calendar, url: string, change: Change, previous: RawObject | undefined, links: Links): OutboxEntry => {
        const uid = change.type === 'delete' && previous ? uidOf(previous) : undefined;
        // What is shown may still be on its way: found on the server, it is no change made elsewhere.
        const tried = writing.has(url) && previous ? [previous.data] : undefined;
        return withLinks({ ...newEntry({ accountId: cal.accountId, calendarId: cal.id, url, change, baseEtag: previous?.etag, at: madeNow() }), ...(uid ? { uid } : {}), ...(tried ? { tried } : {}) }, links);
      };

      /** After a change was given up: what the server has, unless the item was changed again meanwhile. */
      const showUnlessChanged = (entry: OutboxEntry, server: { etag: string; data: string } | null) => {
        if (!entryForUrl(entry.url)) showServerVersion(entry.calendarId, entry.url, server);
      };

      const clearSyncCursor = (calId: string) => {
        set((s) => ({
          calendars: s.calendars.map((c) => (c.id === calId ? { ...c, ctag: undefined, syncToken: undefined } : c)),
        }));
      };

      /**
       * The server's copy of a conflict's item as it is now (`null`: gone
       * there). Out of reach, the copy kept with the conflict, and a full sync
       * is asked for to bring a newer one.
       */
      const serverCopyNow = async (entry: OutboxEntry): Promise<{ etag: string; data: string } | null> => {
        const kept = entry.server ?? null;
        const cal = calendarById(entry.calendarId);
        const account = cal && accountById(cal.accountId);
        if (!cal?.remoteId || !account) return kept;
        try {
          if (knownOffline()) throw new BackendError('network', 'offline');
          const got = await backendFor(account).getObjects(cal.remoteId, [entry.url]);
          return got[0] ? { etag: got[0].etag, data: got[0].data } : null;
        } catch {
          clearSyncCursor(cal.id);
          void get().syncAccount(account.id, { full: true }).catch(() => {});
          return kept;
        }
      };

      /**
       * After a change was given up: shows what the server has, asked for, or
       * nothing when it never had the item. With `keeps`, a new item that got
       * there all the same is deleted: it was given up, and those are the items
       * it was made from. Out of reach, that is left for the next sync.
       */
      const showServerAgain = async (entry: OutboxEntry, keeps?: string[]) => {
        const cal = calendarById(entry.calendarId);
        const account = cal && accountById(cal.accountId);
        if (!cal || !account) return;
        // One that was sent without an answer may have arrived all the same.
        if (entry.kind === 'create' && !entry.stalled) {
          showServerVersion(cal.id, entry.url, null);
          return;
        }
        try {
          if (knownOffline()) throw new BackendError('network', 'offline');
          const backend = backendFor(account);
          const got = cal.remoteId ? await backend.getObjects(cal.remoteId, [entry.url]) : [];
          if (keeps && got[0] && entry.kind === 'create' && entry.data !== undefined && saysTheSame(got[0].data, entry.data)) {
            await backend.deleteObject(entry.url, got[0].etag || undefined);
            got.length = 0;
          }
          showServerVersion(cal.id, entry.url, got[0] ? { etag: got[0].etag, data: got[0].data } : null);
          // One still on its way may land after this, and a sync have seen it before: the next one looks at everything.
          if (entry.kind === 'create') clearSyncCursor(cal.id);
        } catch {
          // Out of reach: clear cursors (and the stale item's etag) so the next online sync refetches the server's version.
          clearSyncCursor(cal.id);
          const cur = get().objects[cal.id]?.[entry.url];
          if (entry.kind === 'create') {
            showServerVersion(cal.id, entry.url, null);
            if (keeps && entry.data !== undefined) {
              const item: GivenUp = { url: entry.url, etag: '', calendarId: cal.id, data: entry.data, keeps };
              await editGivenUp((list) => [...list.filter((o) => o.url !== item.url), item]).catch((err) => console.warn('Could not note a given up item', errorKind(err)));
            }
          } else if (cur && cur.etag) {
            setObjects(cal.id, { ...get().objects[cal.id], [entry.url]: { ...cur, etag: '' } });
            cacheObjects(cal.id);
          }
          void get().syncAccount(account.id, { full: true }).catch(() => {});
        }
      };

      /**
       * Copies of a move deleted again before they were sent, by URL: what they
       * were to bring, and the original they were made from. An undo makes the
       * copy again, and the original may have gone by then.
       */
      const withdrawn = new Map<string, Pick<OutboxEntry, 'gives' | 'original'>>();

      /**
       * Daybook: keeps a write on the device to send with the next sync. It is
       * on screen already; now it is on disk too, and in the outbox, folded
       * into a change of the same item that waits already.
       */
      const queueWrite = (cal: Calendar, url: string, change: Change, previous: RawObject | undefined, trySoon = true, links: Links = {}, note?: OutboxEntry): Applied => {
        // When it was made, not when sending it failed: a change of the same item may have been made since.
        const at = note?.at ?? madeNow();
        const waiting = entryForUrl(url);
        let entry: OutboxEntry | null;
        let kept: Promise<void>;
        // The phone's background refresh leaves items with waiting changes alone, by UID (lib/reminders.ts).
        const uid = change.type === 'delete' && previous ? uidOf(previous) : undefined;
        // A send that found the server out of reach is marked: only then may the banner show with a connection.
        const failed = trySoon ? {} : { stalled: true, ...(change.type === 'delete' ? {} : { tried: [change.data] }) };
        const mark = (e: OutboxEntry | null): OutboxEntry | null => (e ? withLinks({ ...e, ...(uid ? { uid } : {}), ...failed }, links) : null);
        const again = change.type === 'create' ? withdrawn.get(url) : undefined;
        if (waiting) {
          // A create on its way to the server cannot be called back: deleting it
          // again waits as a delete, sent once the create has arrived.
          entry = mark(
            change.type === 'delete' && waiting.kind === 'create' && sendingEntries.has(waiting.id)
              ? { ...waiting, kind: 'delete', data: undefined, etag: '', at }
              : fold(waiting, change, at),
          );
          // What it was to bring moves on (the rest of a split series, moved to another calendar
          // before it was sent): the changes held for it now wait for the copy that takes its place.
          const passedOn = change.type === 'delete' ? waiting.gives : undefined;
          let passed = false;
          const list = outboxEntries()
            .map((e) => {
              if (e.id === waiting.id) return entry;
              if (!passedOn || !e.gives?.some((g) => links.awaits?.includes(g))) return e;
              passed = true;
              return withLinks({ ...e, original: e.original ?? waiting.original }, { gives: passedOn });
            })
            .filter((e): e is OutboxEntry => !!e);
          if (passedOn && !passed) {
            const source = outboxEntries().find((e) => e.kind === 'delete' && heldBy(e, [waiting]).length);
            const original = waiting.original ?? (source && waiting.data !== undefined ? { calendarId: source.calendarId, url: source.url, data: waiting.data } : undefined);
            withdrawn.set(url, { gives: passedOn, original });
          }
          // Made and deleted before the server saw it: gone from the calendar's copy on disk first, or it would turn up again there.
          if (!entry) cacheObjects(cal.id);
          kept = setOutbox(list, note && [note]);
        } else {
          entry = mark({ ...noteOf(cal, url, change, previous, links), at });
          kept = setOutbox([...outboxEntries(), entry!], note && [note]);
        }
        if (again && entry) {
          withdrawn.delete(url);
          const back = withLinks({ ...entry, original: entry.original ?? again.original }, { gives: again.gives });
          entry = back;
          kept = setOutbox(outboxEntries().map((e) => (e.id === back.id ? back : e)));
        }
        // The change first, then the item as it is now: stopped in between, the app still knows that the server has not got it.
        void kept.then(() => cacheObjects(cal.id)).catch(() => {});
        // Said only when the server is out of reach (no connection, or the send just failed): a change that merely
        // waits behind one still on its way (`trySoon`, with a connection) is sent in a moment and needs no notice.
        // And once it is known whether the device kept it (a full disk does not).
        if (entry && (!trySoon || knownOffline())) {
          const waits = entry;
          kept.then(
            () => notifyQueued(waits, true),
            () => notifyQueued(waits, false),
          );
        }
        // With a connection, the change need not wait for the next round. A
        // sync already running may be past its sending step: a fresh one follows it.
        if (trySoon && !knownOffline()) void syncAfresh(cal.accountId).catch(() => {});
        return { calendarId: cal.id, url, type: change.type, previous, queued: true };
      };

      /** Whether `cur` does not know yet that `sent` went out without an answer. */
      const untold = (cur: OutboxEntry, sent: OutboxEntry): boolean => sent.data !== undefined && !cur.tried?.includes(sent.data);
      const withTried = (cur: OutboxEntry, sent: OutboxEntry): OutboxEntry => (untold(cur, sent) ? { ...cur, tried: [...(cur.tried ?? []), sent.data!] } : cur);

      /**
       * The original of a move was changed on another device before it was
       * deleted (`server`: as it is now). When the move changed the calendar
       * alone and the copy is still as it wrote it, the copy takes that over,
       * and only then is the original free to go: true. False when it is the
       * user's to say; rejects when the server is out of reach.
       */
      const takeOver = async (entry: OutboxEntry, server: { etag: string; data: string }): Promise<boolean> => {
        const { moved } = entry;
        const target = moved && calendarById(moved.calendarId);
        if (!moved?.same || !target?.remoteId || target.readOnly || target.accountId !== entry.accountId || !goesAlong(moved.data, server.data)) return false;
        const done = (entries: OutboxEntry[]) => entries.map((e) => (e.id === entry.id && e.moved ? { ...e, etag: server.etag, moved: { ...moved, data: server.data } } : e));
        const waiting = entryForUrl(moved.url);
        if (waiting) {
          // Not stored yet (a server with one UID per account): it is sent as the original is now.
          if (waiting.kind !== 'create' || waiting.state !== 'pending' || waiting.data !== moved.data || writing.has(moved.url)) return false;
          await setOutbox(done(outboxEntries()).map((e) => (e.id === waiting.id ? { ...e, data: server.data } : e)));
          showServerVersion(target.id, moved.url, { etag: '', data: server.data });
          return true;
        }
        if (writing.has(moved.url) || !get().objects[target.id]?.[moved.url]) return false;
        // A change of the copy made here meanwhile waits behind this.
        hold(writing, moved.url);
        try {
          const backend = backendFor(accountById(target.accountId)!);
          const [copy] = await backend.getObjects(target.remoteId, [moved.url]);
          if (!copy || entryForUrl(moved.url)) return false;
          let saved: { etag: string; data: string } | null = copy;
          // It may have it already: the app was stopped before the original was deleted.
          if (!isWhatWasSent(server.data, copy.data)) {
            if (!copy.etag || !isWhatWasSent(moved.data, copy.data)) return false;
            saved = await backend.putObject(target, moved.url, server.data, 'update', copy.etag);
            wrote(target.id, moved.url, copy.etag);
            notifyServerWrite(target.id);
          }
          if (!entryForUrl(moved.url)) showServerVersion(target.id, moved.url, saved ? { etag: saved.etag, data: saved.data } : { etag: '', data: server.data });
        } catch (err) {
          if (isBackendError(err, ...QUEUE_CODES) || isBusy(err)) throw err;
          return false;
        } finally {
          release(writing, moved.url);
        }
        await setOutbox(done(outboxEntries()));
        return true;
      };

      /**
       * Daybook: sends what waits for the account, oldest first. A change the
       * server took a different turn on becomes a conflict, one it refuses
       * becomes failed; both wait for the user. Out of reach: stops and throws,
       * the rest waits for the next sync. A change that takes an item away waits
       * until the change that puts it elsewhere has arrived (`heldBy`), however
       * long that takes: the server must not lose its only copy.
       */
      const flushOutbox = async (accountId: string, backend: CalendarBackend, alive: () => boolean) => {
        // Changes on disk that could not be read at start are sent too, once they can be.
        if (outboxUnread()) {
          await retryUnreadOutbox();
          if (!outboxUnread()) takeLater();
        }
        let order = pendingFor(accountId).map((e) => e.id);
        const deferred = new Set<string>();
        /** Deletes of a move whose copy took over what changed in the original: tried once more, then it is the user's to say. */
        const caughtUp = new Set<string>();
        /** Held ones, looked at again once something arrived. */
        let held: string[] = [];
        let arrived = false;
        for (;;) {
          if (!order.length && arrived) {
            order = held;
            held = [];
            arrived = false;
          }
          const nextId = order.shift();
          if (!nextId) break;
          if (!alive()) return;
          // Read again for each: an entry may have been withdrawn, folded or discarded while earlier ones were sent.
          const sent = outboxEntries().find((e) => e.id === nextId);
          if (!sent || sent.state !== 'pending' || sent.accountId !== accountId) continue;
          const cal = calendarById(sent.calendarId);
          if (!cal) {
            // Nowhere to send it, and others wait for it: the user decides.
            await replaceEntry(sent.id, sent.gives ? { ...sent, state: 'failed', error: t('data.calendarMissing') } : null);
            continue;
          }
          const before = heldBy(sent, outboxEntries());
          // A server with one UID per account takes the copy of a move only once the original is gone.
          const makesRoom = sent.kind === 'delete' && before.length > 0 && before.every((e) => deferred.has(e.id));
          if (before.length && !makesRoom) {
            held.push(sent.id);
            continue;
          }
          // A direct write of this item is still on its way: this change goes once it has arrived,
          // in a sync shortly after, not racing it (and never marked as out of reach for it). So does the copy of a move
          // whose original is still on its way.
          if (writing.has(sent.url) || tooEarly(sent) || outboxEntries().some((e) => writing.has(e.url) && heldBy(e, [sent]).length)) {
            if (!retryTimers.has(accountId)) {
              retryTimers.set(
                accountId,
                setTimeout(() => {
                  retryTimers.delete(accountId);
                  void syncAfresh(accountId).catch(() => {});
                }, 1500),
              );
            }
            continue;
          }
          hold(writing, sent.url);
          sendingEntries.add(sent.id);
          // Stopped before the answer, the app has to know that it was sent.
          noteSending([sent]);
          try {
            if (sent.kind === 'delete') {
              if (makesRoom) {
                // From here until the copy is stored the item exists only in this list: the original is kept with the copy.
                const got = cal.remoteId ? await backend.getObjects(cal.remoteId, [sent.url]) : [];
                const giver = outboxEntries().find((e) => e.id === before[0].id);
                if (got[0] && giver) await replaceEntry(giver.id, { ...giver, original: { calendarId: cal.id, url: sent.url, data: got[0].data } });
              }
              await backend.deleteObject(sent.url, sent.etag || undefined);
              wrote(cal.id, sent.url, sent.etag);
              arrived = true;
              notifyServerWrite(cal.id);
              const now = outboxEntries().find((e) => e.id === sent.id);
              if (now?.kind === 'delete') await replaceEntry(sent.id, null);
              // Made again (an undo) while the delete was on its way: the server has nothing there now.
              else if (now) await replaceEntry(sent.id, { ...now, kind: 'create', etag: '', tried: undefined });
              continue;
            }
            const saved = await backend.putObject(cal, sent.url, sent.data ?? '', sent.kind, sent.kind === 'update' ? sent.etag || undefined : undefined);
            wrote(cal.id, sent.url, sent.kind === 'create' ? null : sent.etag);
            notifyServerWrite(cal.id);
            arrived = true;
            const now = outboxEntries().find((e) => e.id === sent.id);
            if (now && now.data === sent.data && now.kind === sent.kind) {
              // Shown before the entry goes: a change made while that is written to disk builds on it.
              // Stored but not readable back: without an etag, the one it had is of the version before.
              showServerVersion(cal.id, sent.url, saved ? { etag: saved.etag, data: saved.data } : { etag: '', data: sent.data ?? '' });
              await replaceEntry(sent.id, null);
              if (!saved) void syncAfresh(accountId).catch(() => {});
            } else if (now) {
              // Changed again while it was on its way: what waits now builds on what was just stored, and nothing waits for it any more.
              await replaceEntry(sent.id, { ...now, kind: now.kind === 'delete' ? 'delete' : 'update', etag: saved?.etag ?? '', tried: undefined, gives: undefined, original: undefined });
            }
          } catch (err) {
            if (isBackendError(err, ...QUEUE_CODES)) {
              // Out of reach: the banner may now say it waits, even with a connection.
              const cur = outboxEntries().find((e) => e.id === sent.id);
              const remade = sent.kind === 'delete' && !!cur && cur.kind !== 'delete';
              if (cur && cur.state === 'pending' && (!cur.stalled || remade || untold(cur, sent))) await replaceEntry(cur.id, { ...withTried(cur, sent), stalled: true, ...(remade ? { remade } : {}) }).catch(() => {});
              throw err;
            }
            // A new item refused, and deleted here meanwhile: it was never there.
            if (sent.kind === 'create' && isBackendError(err, 'forbidden', 'conflict') && (err.uidConflict || err.code === 'forbidden') && outboxEntries().find((e) => e.id === sent.id)?.kind === 'delete') {
              await replaceEntry(sent.id, null);
              continue;
            }
            // A server with one UID per account (iCloud, SOGo, ...) refuses the
            // copy of a move while the original is there: the delete that waits
            // goes first, then the copy is tried once more. Never a conflict:
            // nothing was deleted elsewhere.
            if (sent.kind === 'create' && err instanceof BackendError && err.uidConflict) {
              if (!deferred.has(sent.id) && pendingFor(accountId).some((e) => e.kind === 'delete' && e.id !== sent.id)) {
                deferred.add(sent.id);
                // The deletes held for it are let through first (`makesRoom`).
                order = [...order, ...held, sent.id];
                held = [];
                continue;
              }
              const cur = { ...sent, ...(outboxEntries().find((e) => e.id === sent.id) ?? {}) };
              // The delete that makes room did not get through this time (a busy server): both go with the next sync. Or it
              // needs the user's choice, which settles this one too.
              if (outboxEntries().some((e) => e.accountId === accountId && e.kind === 'delete' && e.state !== 'failed' && heldBy(e, [cur]).length)) {
                await replaceEntry(sent.id, { ...cur, stalled: true });
                continue;
              }
              await replaceEntry(sent.id, { ...cur, state: 'failed', error: clip(errorText(err), MAX_ERROR) });
              continue;
            }
            // A server that is busy or restarting, or an item locked for the moment: this change stays as it is for the
            // next sync. The others go on, so an item the server always fails on does not hold up the account.
            if (isBusy(err)) {
              const cur = outboxEntries().find((e) => e.id === sent.id);
              if (cur && (!cur.stalled || untold(cur, sent))) await replaceEntry(cur.id, { ...withTried(cur, sent), stalled: true }).catch(() => {});
              continue;
            }
            const gone = isBackendError(err, 'not-found');
            if (isBackendError(err, 'conflict') || gone) {
              if (sent.kind === 'delete' && gone) {
                const now = outboxEntries().find((e) => e.id === sent.id);
                if (now && now.kind !== 'delete') await replaceEntry(sent.id, { ...now, kind: 'create', etag: '' });
                else await replaceEntry(sent.id, null);
                continue;
              }
              // What the server has now. A failure to ask is out of reach too.
              const got = cal.remoteId ? await backend.getObjects(cal.remoteId, [sent.url]) : [];
              const server = got[0] ? { etag: got[0].etag, data: got[0].data } : null;
              const now = outboxEntries().find((e) => e.id === sent.id);
              if (sent.kind === 'delete' && !server) {
                if (now && now.kind !== 'delete') await replaceEntry(sent.id, { ...now, kind: 'create', etag: '' });
                else await replaceEntry(sent.id, null);
                continue;
              }
              if (!server && now?.remade) {
                await replaceEntry(sent.id, { ...now, kind: 'create', etag: '', remade: undefined, tried: undefined });
                order.push(sent.id);
                continue;
              }
              // The same as here: an earlier send arrived and only its answer was lost.
              if (server && sent.data !== undefined && isWhatWasSent(sent.data, server.data)) {
                wrote(cal.id, sent.url, sent.kind === 'create' ? null : sent.etag);
                arrived = true;
                if (now && now.kind === sent.kind && now.data === sent.data) {
                  showServerVersion(cal.id, sent.url, server);
                  await replaceEntry(sent.id, null);
                } else if (now) {
                  await replaceEntry(sent.id, { ...now, kind: now.kind === 'delete' ? 'delete' : 'update', etag: server.etag, tried: undefined });
                }
                continue;
              }
              // Or one before it, changed here again since: this change goes over that.
              if (server && now?.tried?.some((data) => isWhatWasSent(data, server.data))) {
                await replaceEntry(sent.id, { ...now, kind: now.kind === 'delete' ? 'delete' : 'update', etag: server.etag, tried: undefined, gives: undefined, original: undefined });
                order.unshift(sent.id);
                continue;
              }
              if (server && now?.moved && !caughtUp.has(sent.id)) {
                caughtUp.add(sent.id);
                const taken = await takeOver(now, server).catch((busy) => {
                  if (isBusy(busy)) return undefined;
                  throw busy;
                });
                if (taken) order.unshift(sent.id);
                // Busy: as it is, for the next sync.
                if (taken !== false) continue;
              }
              const latest = { ...sent, ...(outboxEntries().find((e) => e.id === sent.id) ?? {}) };
              // Moved, and the copy deleted here since: to the user the item is deleted.
              const { moved, ...rest } = latest;
              await replaceEntry(sent.id, { ...(moved && !get().objects[moved.calendarId]?.[moved.url] ? rest : latest), state: 'conflict', server });
            } else {
              await replaceEntry(sent.id, { ...sent, ...(outboxEntries().find((e) => e.id === sent.id) ?? {}), state: 'failed', error: clip(errorText(err), MAX_ERROR) });
            }
          } finally {
            sendingEntries.delete(sent.id);
            // A tab that gives way to another one stored nothing of this: with the list on disk as it was, the note still counts.
            if (tabIsCurrent()) sendingDone([sent]);
            release(writing, sent.url);
          }
        }
      };

      /** Where and how `op` is written. `edit`: the edit of several changes it is part of, for the outbox (see Links). */
      const writeOf = (op: Op, edit?: string): { cal: Calendar; backend: CalendarBackend; url: string; change: Change; links: Links } => {
        const links: Links = !edit ? {} : op.type === 'create' ? { gives: [edit] } : { awaits: [edit], ...(op.moved ? { moved: op.moved } : {}) };
        if (op.type === 'create') {
          const { cal, backend } = writable(calendarById(op.calendarId), 'data.calendarMissing');
          return { cal, backend, url: backend.objectUrl(cal, op.uid), change: { type: 'create', data: op.data }, links };
        }
        const { cal, backend } = writable(findCalendarByObject(op.url), 'data.itemMissing');
        return { cal, backend, url: op.url, change: op.type === 'delete' ? { type: 'delete', etag: op.etag } : { type: 'update', data: op.data, etag: op.etag }, links };
      };

      /**
       * Notes all of an edit before any of it is sent: an app stopped half-way
       * finishes it at the next start. All or none: a move's delete noted
       * without its copy would take the item away. So none for one that is
       * partly on the device; its writes to a server are noted one by one.
       * `original`: of a move, for its copy (OutboxEntry).
       */
      const noteOps = (ops: Op[], edit?: string, original?: OutboxEntry['original']): OutboxEntry[] | undefined => {
        try {
          const notes = ops.map((op) => {
            const { cal, backend, url, change, links } = writeOf(op, edit);
            if (!backend.remote) return undefined;
            const note = noteOf(cal, url, change, get().objects[cal.id]?.[url], links);
            return original && op.type === 'create' ? { ...note, original } : note;
          });
          if (!notes.every((n) => !!n)) return undefined;
          noteSending(notes);
          return notes;
        } catch {
          // The write itself says what is wrong.
          return undefined;
        }
      };

      /**
       * Applies `ops` as one edit: all of them, or none (as far as that is
       * possible). `notes`: made before, for these and what follows them.
       */
      const applyAll = async (ops: Op[], edit?: string, notes = noteOps(ops, edit)): Promise<string[]> => {
        const applied: Applied[] = [];
        try {
          for (const [i, op] of ops.entries()) {
            const { cal, backend, url, change, links } = writeOf(op, edit);
            applied.push(await writeObject(cal, backend, url, change, links, notes?.[i]));
          }
        } catch (err) {
          // The one refused and what was to follow it, in one go.
          if (notes) sendingDone(notes.slice(applied.length));
          // To the user a batch is one edit (ending a series and starting
          // the one that follows it, say). Half of it is worse than none.
          for (const done of [...applied].reverse()) {
            await revert(done).catch((inner) => console.warn('Could not take back a partly applied change', errorKind(inner)));
          }
          throw err;
        }
        return applied.map((a) => a.url);
      };

      /** One try at a move; `moved`: what its delete notes of the copy. */
      const move = async (source: Calendar, obj: RawObject, targetCalendarId: string, data: string, uid: string, moved: OutboxEntry['moved']) => {
        const { url } = obj;
        const copy: Op = { type: 'create', calendarId: targetCalendarId, uid, data };
        const remove: Op = { type: 'delete', url, etag: obj.etag, moved };
        // An edit made just before the move may have arrived since: the same item, under a new etag.
        const removeNow = (): WriteOp => {
          const cur = get().objects[source.id]?.[url];
          return { ...remove, etag: (cur && isWhatWasSent(obj.data, cur.data) && cur.etag) || obj.etag };
        };
        // Waiting in the outbox, the delete is held until the copy has arrived.
        const edit = crypto.randomUUID();
        const original = { calendarId: source.id, url, data: obj.data };
        // Both steps are noted before the first. From the device, the original goes only once the copy is stored or waits:
        // an app stopped before that takes it away at the next start (`finishMoves`).
        const both = noteOps([copy, remove], edit);
        const making = unconfirmed.get(url);
        if (making && !making.previous) movedEarly.set(edit, url);
        let copied: string;
        try {
          [copied] = await applyAll([copy], edit, both ?? noteOps([copy], edit, original));
        } catch (err) {
          movedEarly.delete(edit);
          // Servers that enforce one UID per account (iCloud, SOGo, ...)
          // reject the copy with a no-uid-conflict precondition. Delete
          // first in that case and restore the original if the copy fails.
          if (!(err instanceof BackendError && err.uidConflict)) throw err;
          // From the delete on, until the copy or the original is stored
          // again, the item exists only here; it is written down first, and
          // a later sync puts it back if both writes fail.
          moving.add(url);
          try {
            // Noted anew before anything else: stopped here, the app would forget the move.
            const notes = noteOps([remove, copy], edit, original);
            await editRestores((list) => [...list.filter((o) => o.url !== url), obj]).catch((full) => {
              if (notes) sendingDone(notes);
              throw full;
            });
            const forget = () => editRestores((list) => list.filter((o) => o.url !== url)).catch((e) => console.warn('Could not update the items to put back', e));
            try {
              // Linked, like above: sent without an answer it waits, and is given up with the copy.
              await applyAll([removeNow()], edit, notes);
            } catch (third) {
              await forget();
              throw third;
            }
            try {
              const [late] = await applyAll([copy], edit, notes?.slice(1));
              // The connection went in between: the copy waits, and the original with it.
              const queued = entryForUrl(late);
              if (queued) await replaceEntry(queued.id, { ...queued, original });
            } catch (second) {
              try {
                await get().applyOps([{ type: 'create', calendarId: source.id, uid, data: obj.data }]);
                await forget();
              } catch (restore) {
                console.warn('Could not put the item back yet', errorKind(restore));
              }
              // What the user tried to do is what failed.
              throw second;
            }
            await forget();
          } finally {
            moving.delete(url);
          }
          return;
        }
        try {
          // A calendar on the device has no delete to hold: the original goes at once, and is kept with the copy that waits.
          const queued = source.accountId === LOCAL_ACCOUNT_ID ? entryForUrl(copied) : undefined;
          if (queued) await replaceEntry(queued.id, { ...queued, original });
          await applyAll([removeNow()], edit, both?.slice(1));
        } catch (err) {
          // Otherwise the item would now be in both calendars.
          const stray = get().objects[targetCalendarId]?.[copied];
          if (stray) await get().applyOps([{ type: 'delete', url: copied, etag: stray.etag }]).catch(() => {});
          throw err;
        } finally {
          movedEarly.delete(edit);
        }
      };

      /**
       * Of a move whose original was changed elsewhere, the original is kept:
       * it stays where it is, and the copy goes, unless that was changed since
       * or is the only one left. Both are asked for now; out of reach, it
       * rejects and the choice is still open.
       */
      const keepOriginal = async (entry: OutboxEntry, moved: NonNullable<OutboxEntry['moved']>) => {
        const now = async (calendarId: string, url: string): Promise<{ etag: string; data: string } | undefined> => {
          const cal = calendarById(calendarId);
          const account = cal && accountById(cal.accountId);
          if (!cal || !account) return undefined;
          const backend = backendFor(account);
          if (!backend.remote) return get().objects[cal.id]?.[url];
          return cal.remoteId ? (await backend.getObjects(cal.remoteId, [url]))[0] : undefined;
        };
        const original = await now(entry.calendarId, entry.url);
        const waiting = entryForUrl(moved.url);
        const copy = original && !waiting ? await now(moved.calendarId, moved.url) : undefined;
        if (!outboxEntries().some((e) => e.id === entry.id && e.state === 'conflict')) return;
        const show = () => showUnlessChanged(entry, original ? { etag: original.etag, data: original.data } : null);
        if (original && waiting?.kind === 'create' && waiting.data === moved.data) {
          // Not on the server yet, or without an answer.
          await giveUp([waiting, entry], async (_dropped, sent) => {
            show();
            await showServerAgain(sent ? { ...waiting, stalled: true } : waiting, [entry.url]);
          });
          return;
        }
        const target = calendarById(moved.calendarId);
        const shown = get().objects[moved.calendarId]?.[moved.url];
        if (!original || !copy || !target || !shown || entryForUrl(moved.url) || writing.has(moved.url) || !isWhatWasSent(moved.data, copy.data) || !isWhatWasSent(moved.data, shown.data)) {
          await giveUp([entry], show);
          return;
        }
        if (target.accountId === LOCAL_ACCOUNT_ID) {
          await giveUp([entry], show);
          await get().applyOps([{ type: 'delete', url: moved.url, etag: shown.etag }]);
          return;
        }
        // In one go: stopped in between, the app would leave the item in both calendars.
        const remove = { ...newEntry({ accountId: target.accountId, calendarId: target.id, url: moved.url, change: { type: 'delete', etag: copy.etag }, at: madeNow() }), uid: uidOf(shown) };
        clearSyncCursor(entry.calendarId);
        showServerVersion(target.id, moved.url, null);
        const kept = setOutbox(outboxEntries().map((e) => (e.id === entry.id ? remove : e)));
        show();
        await kept;
        if (!knownOffline()) await syncAfresh(target.accountId).catch(() => {});
      };

      /** Drops the changes of a calendar or an account that goes, and those elsewhere that waited for one of them: a move's original stays. */
      const dropWaiting = async (going: (e: OutboxEntry) => boolean) => {
        const gone = outboxEntries().filter(going);
        if (gone.length) await giveUp(gone).catch((err) => console.warn('Could not put back moved items yet', errorKind(err)));
      };

      /**
       * Daybook: gives up changes that wait, and with them the ones that only
       * take away what they were to bring: a move whose copy is discarded leaves
       * the original where it was. Those show what the server has again, and so
       * does what was given up (`show`). An original that is gone already goes
       * back, unless the item turns out to be where it was moved to; it is
       * written down first, so that a later sync does it if this cannot.
       * Rejects then.
       */
      const giveUp = async (going: OutboxEntry[], show?: (dropped: OutboxEntry[], sent: boolean) => void | Promise<void>) => {
        const originals = going.flatMap((e) => (e.original && calendarById(e.original.calendarId) ? [{ ...e.original, etag: '' }] : []));
        if (originals.length) await editRestores((list) => [...list.filter((o) => !originals.some((x) => x.url === o.url)), ...originals]);
        // On its way to the server at this moment, or there since the user asked.
        const sent = going.some((e) => sendingEntries.has(e.id) || !outboxEntries().some((x) => x.id === e.id));
        const { rest, dropped } = withoutChanges(going, outboxEntries());
        // Until the server was asked what it has, the copy on disk says that it is not known: an app stopped before that
        // would show what was given up for good.
        const unknown = [...going, ...dropped].flatMap((e) => {
          const cur = get().objects[e.calendarId]?.[e.url];
          clearSyncCursor(e.calendarId);
          return cur ? [{ url: e.url, calendarId: e.calendarId, previous: { ...cur, etag: '' } }] : [];
        });
        for (const u of unknown) unconfirmed.set(u.url, u);
        for (const id of new Set(unknown.map((u) => u.calendarId))) cacheObjects(id);
        try {
          await setOutbox(rest, [...going, ...dropped]);
          for (const e of dropped) await showServerAgain(e);
          await show?.(dropped, sent);
        } finally {
          for (const u of unknown) if (unconfirmed.get(u.url) === u) unconfirmed.delete(u.url);
          for (const id of new Set(unknown.map((u) => u.calendarId))) cacheObjects(id);
        }
        const there = going.flatMap((e) => (e.original && get().objects[e.calendarId]?.[e.url] ? [e.original.url] : []));
        if (there.length) await editRestores((list) => list.filter((o) => !there.includes(o.url)));
        for (const id of new Set(originals.map((o) => calendarById(o.calendarId)?.accountId))) if (id) await putBack(id);
      };

      /** Undoes one applied write, at the URL it went to. */
      const revert = async (done: Applied) => {
        const { cal, backend } = writable(calendarById(done.calendarId), 'data.calendarMissing');
        const current = get().objects[cal.id]?.[done.url];
        if (done.type === 'create') {
          if (current) await writeObject(cal, backend, done.url, { type: 'delete', etag: current.etag });
        } else if (done.previous) {
          const data = done.previous.data;
          await writeObject(cal, backend, done.url, current ? { type: 'update', data, etag: current.etag } : { type: 'create', data });
        }
      };

      /**
       * Tells a server-side calendar about a change that was already made
       * here. A failure keeps the change on the device and is reported
       * (`onCalendarPatchFailure`), with a retry that sends what the calendar
       * shows by then.
       */
      const pushCalendarPatch = (cal: Calendar, patch: RemoteCalendarPatch) => {
        const account = accountById(cal.accountId);
        if (!account || !cal.remoteId) return;
        let backend: CalendarBackend;
        try {
          backend = backendFor(account);
        } catch {
          return;
        }
        if (!backend.remote) return;
        hold(patching, cal.id);
        void backend
          .updateCalendar(cal.remoteId, patch)
          .catch((err) => {
            // The kind only: a server's error names its address.
            console.warn('Could not update the calendar on the server', errorKind(err));
            reportPatchFailure({
              calendar: cal,
              patch,
              error: err,
              retry: () => {
                // Changed again since, or gone: what it shows now is what goes.
                const now = calendarById(cal.id);
                if (!now) return;
                const again: RemoteCalendarPatch = {};
                for (const key of Object.keys(patch) as (keyof RemoteCalendarPatch)[]) (again as Record<string, unknown>)[key] = now[key as keyof Calendar];
                pushCalendarPatch(now, again);
              },
            });
          })
          .finally(() => release(patching, cal.id));
      };

      /**
       * Opens an account's wrapped password into memory, if it is not there
       * yet. Says why when it cannot: `unavailable` (the storage of its key
       * did not open this time) may pass, `lost` will not.
       */
      const openPassword = async (account: Account | undefined): Promise<SecretFailure | undefined> => {
        if (!account?.passwordBox || account.password !== undefined) return undefined;
        const read = await readSecret(account.passwordBox, account.id);
        if ('failure' in read) return read.failure;
        // Changed or removed meanwhile: what is there now wins.
        if (accountById(account.id)?.passwordBox === account.passwordBox) patchAccount(account.id, { password: read.value });
        return undefined;
      };

      /** Wraps passwords that are still stored in clear and unwraps the others for this session. */
      const unlockPasswords = async () => {
        for (const account of get().accounts) {
          if (account.passwordBox && account.password === undefined) {
            // Left without a password, the account says so when it is used.
            await openPassword(account);
          } else if (account.password !== undefined && !account.passwordBox) {
            const passwordBox = await sealSecret(account.password, account.id);
            // Null: this browser cannot keep the key. A password an earlier version stored stays stored as before.
            if (passwordBox) patchAccount(account.id, { passwordBox });
          }
        }
      };

      /** A calendar's objects from disk; `null` when what is there cannot be made sense of. */
      const readObjects = async (calId: string): Promise<ObjectMap | null> => {
        try {
          const list = await loadObjects(calId);
          if (!Array.isArray(list)) return null;
          return Object.fromEntries(
            list
              .filter((o) => typeof o?.url === 'string')
              .map(({ after, ...o }: StoredObject) => {
                if (after !== undefined && after === cursorOf(calId)) wrote(calId, o.url);
                return [o.url, o];
              }),
          );
        } catch {
          return null;
        }
      };

      /** The items of a calendar as they are with a change that waits; true when they were not yet. */
      const layOver = (map: ObjectMap, e: OutboxEntry): boolean => {
        if (e.kind === 'delete') return !!map[e.url] && delete map[e.url];
        if (e.data === undefined || map[e.url]?.data === e.data) return false;
        map[e.url] = { url: e.url, etag: e.etag, calendarId: e.calendarId, data: e.data };
        return true;
      };

      const knownNote = (note: OutboxEntry) => !!accountById(note.accountId) && !!calendarById(note.calendarId);

      /** Moves cut off with the app, whose copy waits now. From a calendar on the device, the original goes now. */
      const finishMoves = async (cutOff: OutboxEntry[]) => {
        // The copy that waits has its original with it, and gives it back should it be given up. Put back by a sync
        // as well (`putBack`), it would turn up again after the user deleted the copy.
        const kept = new Set(cutOff.map((e) => e.original?.url));
        // Nor is there anything to put back of a move that was done, but for the note of that: the copy is there. The original
        // may only be shown still, and be gone from the server.
        const done = (o: RawObject) => {
          const accountId = calendarById(o.calendarId)?.accountId;
          const uid = uidOf(o);
          return !!uid && get().calendars.some((c) => c.accountId === accountId && Object.values(get().objects[c.id] ?? {}).some((x) => x.url !== o.url && uidOf(x) === uid && !entryForUrl(x.url)));
        };
        if ((await loadObjects(RESTORE_KEY))?.length)
          await editRestores((list) => list.filter((o) => !kept.has(o.url) && !done(o))).catch((err) => console.warn('Could not update the items to put back', errorKind(err)));
        for (const { original } of cutOff) {
          const map = original && calendarById(original.calendarId)?.accountId === LOCAL_ACCOUNT_ID ? get().objects[original.calendarId] : undefined;
          if (!original || map?.[original.url]?.data !== original.data) continue;
          const { [original.url]: _moved, ...left } = map;
          setObjects(original.calendarId, left);
          await storeObjects(original.calendarId).catch((err) => console.warn('IndexedDB write failed', err));
        }
      };

      /** Changes another copy of the app may have been sending at the start (takeCutOff): by now it has, or it was stopped. */
      const takeLater = () =>
        void (async () => {
          const cutOff = await takeCutOff(knownNote, takeLater);
          for (const e of cutOff) {
            const map = { ...get().objects[e.calendarId] };
            if (!layOver(map, e)) continue;
            setObjects(e.calendarId, map);
            cacheObjects(e.calendarId);
          }
          await finishMoves(cutOff);
          for (const id of new Set(cutOff.map((e) => e.accountId))) void syncAfresh(id).catch(() => {});
        })().catch((err) => console.warn('Could not read the changes on their way', err));

      const load = async () => {
        if (!accountById(LOCAL_ACCOUNT_ID)) set((s) => ({ accounts: [localAccount(), ...s.accounts] }));
        // Daybook: changes made before a restart wait again.
        await loadOutbox().catch((err) => console.warn('Could not read the changes waiting to sync', err));
        // The app has to start whatever happens here; an account without its
        // password says so when it is used.
        await unlockPasswords().catch((err) => console.warn('Could not prepare stored passwords', err));
        const entries = await Promise.all(get().calendars.map(async (c) => [c, await readObjects(c.id)] as const));
        const objects: Record<string, ObjectMap> = {};
        for (const [cal, map] of entries) {
          const remote = isRemote(accountById(cal.accountId));
          if (!map) {
            // A copy of a server is downloaded again. A local calendar is
            // closed for writing instead: its data may well still be there.
            if (!remote) unreadable.add(cal.id);
            continue;
          }
          // Remote calendars without cached data stay absent so the next
          // sync does a full download.
          if (remote && !Object.keys(map).length) continue;
          objects[cal.id] = map;
        }
        // Without its copy a calendar has nothing its cursor could go on from. Left in place, an item added
        // before the first sync would pass for all there is, and the rest would never be asked for again.
        const missing = new Set(entries.flatMap(([cal]) => (!objects[cal.id] && (cal.ctag || cal.syncToken) ? [cal.id] : [])));
        if (missing.size) set((s) => ({ calendars: s.calendars.map((c) => (missing.has(c.id) ? { ...c, ctag: undefined, syncToken: undefined } : c)) }));
        // Changes that were on their way when the app was stopped wait again, like those that waited.
        const cutOff = await takeCutOff(knownNote, takeLater).catch((err): OutboxEntry[] => {
          console.warn('Could not read the changes on their way', err);
          return [];
        });
        // A change that waits is shown whatever the copy on disk says: the app may have been stopped before that was written.
        const changed = new Set(outboxEntries().flatMap((e) => (calendarById(e.calendarId) && layOver((objects[e.calendarId] ??= {}), e) ? [e.calendarId] : [])));
        // Anything written while we were loading wins over the cache.
        set((s) => ({ objects: { ...objects, ...s.objects }, hydrated: true, revision: s.revision + 1 }));
        // On disk too: once such a change is sent, no sync has a reason to write it there.
        for (const id of changed) cacheObjects(id);
        await finishMoves(cutOff);
        get().refreshHolidayCalendars();
      };

      return {
        hydrated: false,
        accounts: [],
        calendars: [],
        objects: {},
        syncing: {},
        revision: 0,

        init: () => (initializing ??= load()),

        setupLocalDefaults: async () => {
          if (!accountById(LOCAL_ACCOUNT_ID)) set((s) => ({ accounts: [localAccount(), ...s.accounts] }));
          const own = get().calendars.filter((c) => c.accountId === LOCAL_ACCOUNT_ID && !c.readOnly);
          const added: Calendar[] = [];
          if (!own.some((c) => c.components.includes('VEVENT'))) added.push(defaultCalendar('personal', get().calendars));
          if (!own.some((c) => c.components.includes('VTODO'))) added.push(defaultCalendar('tasks', get().calendars));
          if (!added.length) return;
          set((s) => ({ calendars: [...added, ...s.calendars] }));
          // Objects still stored under these ids (the list of calendars was
          // lost, the events were not) come back with them.
          for (const cal of added) {
            const map = await readObjects(cal.id);
            if (!map) unreadable.add(cal.id);
            else if (!(cal.id in get().objects)) setObjects(cal.id, map);
          }
          // Once it is known which of them can be written to.
          fillDefaultCalendars();
        },

        addCalDavAccount: async (input) => {
          const id = crypto.randomUUID();
          // As discovery reads it (https:// when none was typed).
          const serverUrl = normalizeServerUrl(input.serverUrl);
          const username = input.username.trim();
          const info = await discoverCalDav({ serverUrl, username, password: input.managed ? '' : input.password, useProxy: input.useProxy });
          const account: Account = {
            id,
            kind: 'caldav',
            name: input.name?.trim() || info.displayName || `${username}@${new URL(info.homeUrl).host}`,
            serverUrl,
            username,
            password: input.managed ? '' : input.password,
            // Daybook: nothing to wrap for an account whose login the server keeps.
            passwordBox: input.managed ? undefined : noteWrapped(id, await sealSecret(input.password, id)),
            ...(input.managed ? { managed: true } : {}),
            principalUrl: info.principalUrl,
            homeUrl: info.homeUrl,
            email: info.email,
            useProxy: input.useProxy,
          };
          set((s) => ({ accounts: [...s.accounts, account] }));
          try {
            await get().syncAccount(account.id);
          } catch (err) {
            // Not added after all; the form is still open and a second try
            // must not leave two accounts behind.
            await get().removeAccount(account.id);
            throw err;
          }
          return account;
        },

        updateAccount: (id, patch) => patchAccount(id, patch),

        setAccountPassword: async (id, password) => {
          const passwordBox = noteWrapped(id, await sealSecret(password, id));
          patchAccount(id, { password, passwordBox, error: undefined, errorCode: undefined });
        },

        removeAccount: async (id) => {
          if (id === LOCAL_ACCOUNT_ID) return;
          // Another tab still showing the account would write it back, CalDAV password and all.
          await changeAccounts(async () => {
            epochs.set(id, (epochs.get(id) ?? 0) + 1);
            // A sync still running for it is on its own now; an account added
            // under the same id must not be told that one covers it.
            syncLocks.delete(id);
            const cals = get().calendars.filter((c) => c.accountId === id);
            set((s) => {
              const objects = { ...s.objects };
              for (const c of cals) delete objects[c.id];
              const { [id]: _gone, ...syncing } = s.syncing;
              return {
                accounts: s.accounts.filter((a) => a.id !== id),
                calendars: s.calendars.filter((c) => c.accountId !== id),
                objects,
                syncing,
                revision: s.revision + 1,
              };
            });
            for (const c of cals) unreadable.delete(c.id);
            // The parsed copies hold the items' text in clear.
            clearParseCache(`${id}|`);
            for (const listener of removalListeners) {
              try {
                listener(id);
              } catch (err) {
                console.warn('Could not forget a removed account', err instanceof Error ? err.name : typeof err);
              }
            }
            stale.delete(id);
            // Daybook: and the changes that waited for it.
            await dropWaiting((e) => e.accountId === id);
            await deleteSendingOf(id);
            // So do its calendars' own default notifications.
            dropCalendarAlarms((calId) => calId.startsWith(`${id}|`));
            await Promise.all(cals.map((c) => deleteObjects(c.id)));
            // Also what calendars that disappeared earlier may have left behind.
            await deleteObjectsWithPrefix(`${id}|`);
            // And items a move left to be put back, which nothing would put anywhere now.
            await editRestores((list) => list.filter((o) => !o.calendarId?.startsWith(`${id}|`))).catch((err) =>
              console.warn('Could not update the items to put back', err),
            );
            await editGivenUp((list) => list.filter((o) => !o.calendarId.startsWith(`${id}|`))).catch((err) => console.warn('Could not update the given up items', errorKind(err)));
          });
        },

        syncAccount: async (id, options) => {
          const full = !!options?.full;
          const running = syncLocks.get(id);
          if (running) {
            if (!full) return running;
            // One that is out already may be incremental: a full one follows it.
            await running.catch(() => {});
            return get().syncAccount(id, options);
          }
          const p = runSync(id, full).finally(() => {
            if (syncLocks.get(id) === p) syncLocks.delete(id);
          });
          syncLocks.set(id, p);
          return p;
        },

        syncAll: async () => {
          const results = await Promise.allSettled([
            ...get().accounts.map((a) => get().syncAccount(a.id)),
            ...get()
              .calendars.filter((c) => c.subscriptionUrl)
              .map((c) => get().refreshSubscription(c.id)),
          ]);
          const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
          if (failed) throw failed.reason;
        },

        setCalendarVisible: (id, visible) => {
          const cal = calendarById(id);
          if (!cal || cal.visible === visible) return;
          set((s) => ({ calendars: s.calendars.map((c) => (c.id === id ? { ...c, visible } : c)) }));
          pushCalendarPatch(cal, { visible });
        },

        showCalendars: (shown) => {
          const before = get().calendars;
          set((s) => ({ calendars: s.calendars.map((c) => (c.visible === shown(c) ? c : { ...c, visible: shown(c) })) }));
          for (const c of before) if (c.visible !== shown(c)) pushCalendarPatch(c, { visible: shown(c) });
        },

        updateCalendar: async (id, patch) => {
          const cal = calendarById(id);
          if (!cal) return;
          const account = accountById(cal.accountId);
          hold(editing, id);
          try {
            if (account && cal.remoteId) await backendFor(account).updateCalendar(cal.remoteId, patch);
            set((s) => ({ calendars: s.calendars.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
          } finally {
            lastEdit.set(id, ++editClock);
            release(editing, id);
          }
        },

        createCalendar: async (accountId, input) => {
          const account = accountById(accountId);
          if (!account) throw new Error(t('data.accountMissing'));
          const backend = backendFor(account);
          const order = input.order ?? Math.max(0, ...get().calendars.map((c) => c.order)) + 1;
          const visible = input.visible ?? true;
          const remoteId = await backend.createCalendar({ ...input, order, visible });
          if (!backend.remote) {
            const cal: Calendar = {
              id: calendarId(accountId, remoteId),
              accountId,
              remoteId,
              name: input.name,
              color: input.color,
              description: input.description,
              components: input.components,
              readOnly: false,
              visible,
              order,
            };
            set((s) => ({ calendars: [...s.calendars, cal], objects: { ...s.objects, [cal.id]: {} } }));
            return cal;
          }
          // Servers differ in whether a collection address ends with a slash.
          const bare = (value: string | undefined) => value?.replace(/\/$/, '');
          const find = () => get().calendars.find((c) => c.accountId === accountId && bare(c.remoteId) === bare(remoteId));
          await syncAfresh(accountId);
          const created = find();
          if (!created) throw new Error(t('data.calendarNotListed'));
          // Kept per device by backends that do not store them.
          if (created.visible !== visible || (input.order !== undefined && created.order !== order)) {
            const local = { visible, ...(input.order !== undefined ? { order } : {}) };
            set((s) => ({ calendars: s.calendars.map((c) => (c.id === created.id ? { ...c, ...local } : c)) }));
            return { ...created, ...local };
          }
          return created;
        },

        deleteCalendar: async (id) => {
          const cal = calendarById(id);
          if (!cal) return;
          const account = accountById(cal.accountId);
          hold(editing, id);
          try {
            if (account && cal.remoteId) await backendFor(account).deleteCalendar(cal.remoteId);
            unreadable.delete(id);
            set((s) => {
              const objects = { ...s.objects };
              delete objects[id];
              return { calendars: s.calendars.filter((c) => c.id !== id), objects, revision: s.revision + 1 };
            });
          } finally {
            lastEdit.set(id, ++editClock);
            release(editing, id);
          }
          clearParseCache(id, true);
          // Daybook: changes waiting for it have nowhere to go.
          await dropWaiting((e) => e.calendarId === id);
          // Its own default notifications go with it.
          dropCalendarAlarms((calId) => calId === id);
          await deleteObjects(id);
        },

        applyOps: async (ops) => {
          const several = ops.some((o) => o.type === 'create') && ops.some((o) => o.type !== 'create');
          return applyAll(ops, several ? crypto.randomUUID() : undefined);
        },

        resolveConflict: async (entryId, choice) => {
          const entry = outboxEntries().find((e) => e.id === entryId);
          if (!entry || entry.state !== 'conflict') return;
          if (choice === 'theirs' && entry.moved) {
            await keepOriginal(entry, entry.moved);
            return;
          }
          // "Keep mine" sends over the copy the user saw; theirs is shown as the server has it now.
          const server = choice === 'mine' ? (entry.server ?? null) : await serverCopyNow(entry);
          if (choice === 'theirs') {
            await giveUp([entry], () => showUnlessChanged(entry, server));
            return;
          }
          if (choice === 'both' && server && entry.data !== undefined) {
            // The server's version stays where it is; this one becomes an item of its own.
            // The copy is made first: if the server refuses it, the change stays here as the conflict it was.
            const uid = crypto.randomUUID();
            const [copy] = await get().applyOps([{ type: 'create', calendarId: entry.calendarId, uid, data: withNewUid(entry.data, uid) }]);
            // Not sent yet: what was held for this change is held for the copy that took its place.
            const queued = entryForUrl(copy);
            if (queued) await replaceEntry(queued.id, withLinks({ ...queued, original: entry.original }, { gives: entry.gives }));
            await replaceEntry(entry.id, null);
            showServerVersion(entry.calendarId, entry.url, server);
            return;
          }
          // Mine (or both, where there is only one version to keep).
          if (entry.kind === 'delete' && !server) {
            await replaceEntry(entry.id, null);
            return;
          }
          const next: OutboxEntry = server
            ? { ...entry, kind: entry.kind === 'delete' ? 'delete' : 'update', etag: server.etag, state: 'pending', server: undefined, tried: undefined, ...(entry.moved ? { moved: { ...entry.moved, same: false } } : {}) }
            : { ...entry, kind: 'create', etag: '', state: 'pending', server: undefined, tried: undefined };
          await replaceEntry(entry.id, next);
          const account = accountById(entry.accountId);
          // Fresh: one running now may be past its sending step ("keep mine" waited 30 s for the next round).
          if (account && !knownOffline()) await syncAfresh(account.id).catch(() => {});
        },

        retryChange: async (entryId) => {
          const entry = outboxEntries().find((e) => e.id === entryId);
          if (!entry || entry.state === 'pending') return;
          await replaceEntry(entry.id, { ...entry, state: 'pending', error: undefined });
          if (!knownOffline()) await syncAfresh(entry.accountId).catch(() => {});
        },

        discardChange: async (entryId) => {
          const entry = outboxEntries().find((e) => e.id === entryId);
          if (!entry) return;
          if (entry.state === 'conflict') {
            const server = await serverCopyNow(entry);
            await giveUp([entry], () => showUnlessChanged(entry, server));
            return;
          }
          // The copy of a move goes only when the original is known to have stayed.
          await giveUp([entry], (dropped, sent) =>
            showServerAgain(sent ? { ...entry, stalled: true } : entry, !entry.original && (!entry.gives || dropped.length > 0) ? dropped.map((e) => e.url) : undefined),
          );
        },

        moveObject: async (url, targetCalendarId, data, uid) => {
          const source = findCalendarByObject(url);
          const obj = source ? get().objects[source.id][url] : undefined;
          if (!source || !obj) throw new Error(t('data.itemMissing'));
          if (source.id === targetCalendarId) return;
          const to = writeOf({ type: 'create', calendarId: targetCalendarId, uid, data }).url;
          // Nothing of this device's own goes with it.
          const same = !!obj.etag && !entryForUrl(url) && !writing.has(url) && isWhatWasSent(obj.data, data);
          let sent = data;
          try {
            await move(source, obj, targetCalendarId, data, uid, { calendarId: targetCalendarId, url: to, data, same });
          } catch (err) {
            // Changed on another device since the last sync. Nothing was moved; the item goes as it is there now.
            if (!same || !isBackendError(err, 'conflict') || !source.remoteId || entryForUrl(url) || entryForUrl(to) || get().objects[targetCalendarId]?.[to]) throw err;
            const [now] = await backendFor(accountById(source.accountId)!).getObjects(source.remoteId, [url]).catch(() => []);
            if (!now || now.etag === obj.etag || !goesAlong(data, now.data) || entryForUrl(url) || writing.has(url)) throw err;
            showServerVersion(source.id, url, { etag: now.etag, data: now.data });
            sent = now.data;
            await move(source, get().objects[source.id][url], targetCalendarId, sent, uid, { calendarId: targetCalendarId, url: to, data: sent, same });
          }
          // An earlier move of the item that is not done yet: this is where it went.
          if (outboxEntries().some((e) => e.moved?.url === url))
            await setOutbox(outboxEntries().map((e) => (e.moved?.url === url ? { ...e, moved: { calendarId: targetCalendarId, url: to, data: sent, same: e.moved.same && isWhatWasSent(e.moved.data, sent) } } : e)));
        },

        addSubscription: async ({ url, name, color }) => {
          const remoteId = `sub-${crypto.randomUUID()}`;
          const cal: Calendar = {
            id: calendarId(LOCAL_ACCOUNT_ID, remoteId),
            accountId: LOCAL_ACCOUNT_ID,
            remoteId,
            name,
            color,
            components: ['VEVENT', 'VTODO'],
            readOnly: true,
            visible: true,
            order: Math.max(0, ...get().calendars.map((c) => c.order)) + 1,
            subscriptionUrl: normalizeFeedUrl(url),
          };
          // A user name or password in the address would be stored with it, in the clear.
          assertNoCredentials(cal.subscriptionUrl!);
          // Fetch first so an invalid URL does not leave an empty calendar behind.
          const objects = await fetchFeed(cal);
          set((s) => ({ calendars: [...s.calendars, { ...cal, lastFetched: Date.now() }] }));
          setObjects(cal.id, objects);
          cacheObjects(cal.id);
          return cal;
        },

        refreshSubscription: async (calId, force = false) => {
          const cal = calendarById(calId);
          if (!cal?.subscriptionUrl) return;
          // One from the future was fetched with the clock ahead: that says nothing about how old the copy is.
          const age = Date.now() - (cal.lastFetched ?? 0);
          if (!force && age >= 0 && age < SUBSCRIPTION_TTL) return;
          let objects: ObjectMap;
          try {
            objects = await fetchFeed(cal);
          } catch (err) {
            const fetchError = err instanceof Error ? err.message : String(err);
            set((s) => ({ calendars: s.calendars.map((c) => (c.id === calId && c.subscriptionUrl === cal.subscriptionUrl && c.fetchError !== fetchError ? { ...c, fetchError } : c)) }));
            throw err;
          }
          // Removed, or pointed at another feed, while the request was out.
          if (calendarById(calId)?.subscriptionUrl !== cal.subscriptionUrl) return;
          // A feed that brought nothing new redraws and rewrites nothing.
          if (behindOnDisk.has(cal.id) || !sameObjects(get().objects[cal.id], objects)) {
            setObjects(cal.id, objects);
            cacheObjects(cal.id);
          }
          set((s) => ({ calendars: s.calendars.map((c) => (c.id === calId ? { ...c, lastFetched: Date.now(), fetchError: undefined } : c)) }));
        },

        addHolidayCalendar: ({ country, name, color }) => {
          const remoteId = `holidays-${country}-${crypto.randomUUID()}`;
          const cal: Calendar = {
            id: calendarId(LOCAL_ACCOUNT_ID, remoteId),
            accountId: LOCAL_ACCOUNT_ID,
            remoteId,
            name,
            color,
            components: ['VEVENT'],
            readOnly: true,
            visible: true,
            order: Math.max(0, ...get().calendars.map((c) => c.order)) + 1,
            holidayCountry: country,
            holidayVersion: holidayVersion(),
          };
          set((s) => ({ calendars: [...s.calendars, cal] }));
          setObjects(cal.id, holidayObjects(cal));
          cacheObjects(cal.id);
          return cal;
        },

        addBirthdayCalendar: ({ name, color }) => {
          const remoteId = `birthdays-${crypto.randomUUID()}`;
          const cal: Calendar = {
            id: calendarId(LOCAL_ACCOUNT_ID, remoteId),
            accountId: LOCAL_ACCOUNT_ID,
            remoteId,
            name,
            color,
            components: ['VEVENT'],
            readOnly: true,
            visible: true,
            order: Math.max(0, ...get().calendars.map((c) => c.order)) + 1,
            birthdays: true,
          };
          if (!accountById(LOCAL_ACCOUNT_ID)) set((s) => ({ accounts: [localAccount(), ...s.accounts] }));
          set((s) => ({ calendars: [...s.calendars, cal] }));
          return cal;
        },

        setBirthdayObjects: (calId, objects, version) => {
          if (!get().calendars.some((c) => c.id === calId && c.birthdays)) return;
          setObjects(calId, objects);
          cacheObjects(calId);
          set((s) => ({ calendars: s.calendars.map((c) => (c.id === calId ? { ...c, birthdaysVersion: version } : c)) }));
        },

        refreshHolidayCalendars: () => {
          const version = holidayVersion();
          for (const cal of get().calendars) {
            if (!cal.holidayCountry) continue;
            // Generated again when the year changed, and when
            // the copy on disk turned out to be missing.
            const missing = get().hydrated && !(cal.id in get().objects);
            if (cal.holidayVersion === version && !missing) continue;
            setObjects(cal.id, holidayObjects(cal));
            cacheObjects(cal.id);
            set((s) => ({ calendars: s.calendars.map((c) => (c.id === cal.id ? { ...c, holidayVersion: version } : c)) }));
          }
        },

        importObjects: async (calId, items, options = {}) => {
          const { cal, backend } = writable(calendarById(calId), 'data.calendarMissing');
          // The same UID twice in one import: the later one wins, as in a file.
          const unique = [...new Map(items.map((i) => [i.uid, i])).values()];
          const total = unique.length;
          let done = 0;
          let imported = 0;
          // Stored without an answer we could keep; a sync fetches those.
          const unread: string[] = [];
          const report = (extra = 0) => options.onProgress?.(Math.min(done + extra, total), total);
          const checkAborted = () => {
            if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('Aborted', 'AbortError');
          };

          // An item whose UID the calendar already holds replaces that object, wherever it is stored.
          const held = new Map<string, RawObject>();
          for (const raw of Object.values(get().objects[cal.id] ?? {})) {
            const uid = uidOf(raw);
            if (uid) held.set(uid, raw);
          }

          /** One update of the store per batch, and one write to disk. */
          const commit = async (stored: RemoteObject[]) => {
            if (!stored.length || !calendarById(cal.id)) return;
            const before = get().objects[cal.id];
            const map = { ...before };
            for (const o of stored) map[o.url] = { url: o.url, etag: o.etag, calendarId: cal.id, data: o.data };
            if (backend.remote) for (const o of stored) wrote(cal.id, o.url, before?.[o.url]?.etag ?? null);
            setObjects(cal.id, map);
            if (backend.remote) return cacheObjects(cal.id);
            try {
              await storeObjects(cal.id);
            } catch (err) {
              console.warn('IndexedDB write failed', err);
              // Not on disk means not imported: do not show what a restart would lose.
              setObjects(cal.id, before ?? {});
              throw new Error(t('data.storageWrite'));
            }
          };

          const putOne = async (item: NewObject): Promise<RemoteObject | null> => {
            const existing = held.get(item.uid);
            if (existing) return backend.putObject(cal, existing.url, item.data, 'update');
            const url = backend.objectUrl(cal, item.uid);
            try {
              return await backend.putObject(cal, url, item.data, 'create');
            } catch (err) {
              // On the server but not in our copy of it (an import that was
              // cut short): same URL, so the same UID, so the same item.
              if (!isBackendError(err, 'conflict') || err.uidConflict) throw err;
              return backend.putObject(cal, url, item.data, 'update');
            }
          };

          // The bulk call names objects by UID; one that is stored under
          // another name has to be replaced where it is.
          const inBulk = (item: NewObject) => {
            const existing = held.get(item.uid);
            return !!backend.putObjects && (!existing || existing.url === backend.objectUrl(cal, item.uid));
          };
          const bulk = unique.filter(inBulk);
          const single = unique.filter((i) => !inBulk(i));

          try {
            for (let i = 0; i < bulk.length; i += PUT_BATCH) {
              checkAborted();
              const batch = bulk.slice(i, i + PUT_BATCH);
              const stored = await backend.putObjects!(cal, batch, (n) => report(Math.min(n, batch.length)));
              await commit(stored);
              done += batch.length;
              imported += stored.length;
              report();
            }
            for (let i = 0; i < single.length; i += IMPORT_CHUNK) {
              checkAborted();
              const stored: RemoteObject[] = [];
              const failures: unknown[] = [];
              await pooled(single.slice(i, i + IMPORT_CHUNK), IMPORT_CONCURRENCY, async (item) => {
                if (failures.length) return;
                try {
                  const saved = await putOne(item);
                  if (saved) stored.push(saved);
                  else unread.push(item.uid);
                  done++;
                  imported++;
                  report();
                } catch (err) {
                  failures.push(err);
                }
              });
              await commit(stored);
              if (failures.length) throw failures[0];
            }
          } catch (err) {
            // What reached the server without reaching the store comes in with a sync.
            if (backend.remote) void get().syncAccount(cal.accountId).catch(() => {});
            if (options.signal?.aborted) throw err;
            throw new ImportError(err, imported, total);
          }
          if (unread.length) void get().syncAccount(cal.accountId).catch(() => {});
          return imported;
        },
      };
    },
    {
      name: 'calendar.data',
      version: DATA_VERSION,
      storage: dataStorage,
      partialize: (s): PersistedData => ({ accounts: s.accounts.map(storedAccount), calendars: s.calendars }),
      migrate: (state, version) => migrateData(state, version),
      // A state of the current version is not migrated, but checked all the same.
      merge: (stored, current) => (stored ? { ...current, ...migrateData(stored, DATA_VERSION) } : current),
    },
  ),
);

/** Whether the items of a calendar can be deleted: it takes changes. */
export function canDeleteItems(cal: Calendar | undefined): boolean {
  return !!cal && !cal.readOnly;
}

export function calendarsFor(component: ComponentType, calendars: Calendar[]) {
  return calendars.filter((c) => c.components.includes(component)).sort((a, b) => a.order - b.order);
}

/**
 * Calendars of an account that its last sync could not bring up to date (the
 * account's `error` says why). What the store holds for them may be behind
 * the server, so nothing that relies on completeness should be built on it.
 */
export function staleCalendars(accountId: string): string[] {
  return [...(stale.get(accountId) ?? [])];
}

/**
 * True for a local calendar whose stored objects could not be read at start.
 * What the store holds for it (nothing) is not what is on disk, so it must
 * neither be written to nor taken as empty.
 */
export function isUnreadable(calendarId: string): boolean {
  return unreadable.has(calendarId);
}

/**
 * The account new calendars go to unless the user picks another: the one that
 * matches the storage chosen on first run, and the device when there is none.
 */
export function defaultAccountId(): string {
  const mode = useApp.getState().storageMode;
  const match = mode && mode !== 'local' ? useData.getState().accounts.find((a) => a.kind === mode) : undefined;
  return match?.id ?? LOCAL_ACCOUNT_ID;
}

/**
 * Names the calendar and the task list that new items go to where none is
 * named yet: the first visible, writable one of the account new calendars go
 * to (`defaultAccountId`). Settings then shows it instead of "—", and it stays
 * put when more calendars come. Run when calendars first arrive: at the end
 * of the welcome screen, when an account's calendars are first listed (an
 * account was added) and when the device's own are made. Nothing is chosen
 * before the welcome screen has settled where calendars are kept, nor from
 * another account; a calendar or list that is named already stays.
 */
export function fillDefaultCalendars(): void {
  const { onboarded, storageMode } = useApp.getState();
  if (!onboarded || !storageMode) return;
  const accountId = defaultAccountId();
  const settings = useSettings.getState();
  const first = (component: ComponentType) => {
    const own = calendarsFor(component, useData.getState().calendars).filter(
      (c) => c.accountId === accountId && !c.readOnly && !isGeneratedCalendar(c) && !unreadable.has(c.id),
    );
    return (own.find((c) => c.visible) ?? own[0])?.id;
  };
  const patch: Partial<Pick<typeof settings, 'defaultCalendarId' | 'defaultTaskListId'>> = {};
  const calendar = settings.defaultCalendarId ? undefined : first('VEVENT');
  const list = settings.defaultTaskListId ? undefined : first('VTODO');
  if (calendar) patch.defaultCalendarId = calendar;
  if (list) patch.defaultTaskListId = list;
  if (calendar || list) settings.update(patch);
}
