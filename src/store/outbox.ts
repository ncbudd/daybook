// Daybook: changes saved on this device that the server has not confirmed yet.
//
// When a calendar server cannot be reached (no signal, Tower or the tunnel
// down, a session that ended), an edit is not taken back any more: it stays on
// screen, is kept on disk with its calendar, and waits here. The next sync of
// its account sends what waits first, in the order it was made, each change
// checked against the version of the item it started from (its ETag). A change
// the server took a different turn on meanwhile becomes a conflict that the
// user settles: keep mine, keep the other, keep both. One the server refuses
// outright is marked failed, to keep or discard.
//
// The data store (store/data.ts) does the writing; this file holds the list,
// its rules for folding several edits of one item into one, and its copy on disk.
import { create } from 'zustand';
import { runsAlone } from '@/lib/instance';
import { deleteSending, loadQueue, loadSending, saveQueue, saveSending } from '@/lib/storage';

export type OutboxState = 'pending' | 'conflict' | 'failed';

export interface OutboxEntry {
  id: string;
  accountId: string;
  calendarId: string;
  url: string;
  kind: 'create' | 'update' | 'delete';
  /** The item as saved here (create, update). */
  data?: string;
  /** The UID of a deleted item, which has no `data` to read it from. */
  uid?: string;
  /** The version on the server this change started from; empty for a create. */
  etag: string;
  /** When the change was last made. */
  at: number;
  state: OutboxState;
  /** Why the server refused it (`failed`). */
  error?: string;
  /** A send was tried and the server was out of reach: the unsent-changes banner may say so even with a connection. */
  stalled?: boolean;
  /** Made again after a delete that was sent without an answer: gone from the server, it was this device that deleted it. */
  remade?: boolean;
  /**
   * What was sent for this item without an answer since `etag`. The server may
   * have stored one of these: finding it there is no change made elsewhere.
   */
  tried?: string[];
  /** For a conflict: the server's version now; null when it was deleted there. */
  server?: { etag: string; data: string } | null;
  /**
   * The edits (by an id of their own) this change brings an item into being
   * for: the copy of a move, the series that goes on after a split. Until the
   * server has it, the changes that take the original away (`awaits`) are held,
   * or a refused copy would leave the item nowhere.
   */
  gives?: string[];
  /** The edits this change takes something away for: held while any change `gives` for one of them. */
  awaits?: string[];
  /** The original of a move that is gone already, or is about to go, before this copy is stored: giving the copy up puts it back. */
  original?: { calendarId: string; url: string; data: string };
  /**
   * Of the delete that ends a move: where the item went, and the copy as the
   * move wrote it. `same`: the move changed the calendar alone, so a change
   * made to the original elsewhere can go along with it.
   */
  moved?: { calendarId: string; url: string; data: string; same: boolean };
}

/** The edits a change belongs to (see OutboxEntry). */
export type Links = Pick<OutboxEntry, 'gives' | 'awaits' | 'moved'>;

const union = (a: string[] | undefined, b: string[] | undefined): string[] | undefined => {
  const all = [...new Set([...(a ?? []), ...(b ?? [])])];
  return all.length ? all : undefined;
};

const shares = (a: string[] | undefined, b: string[] | undefined): boolean => !!a && !!b && a.some((x) => b.includes(x));

/** `entry` belonging to the edits of `links` as well. Deleting what an entry was to bring gives nothing any more. */
export function withLinks(entry: OutboxEntry, links: Links): OutboxEntry {
  const gives = entry.kind === 'delete' ? undefined : union(entry.gives, links.gives);
  const awaits = union(entry.awaits, links.awaits)?.filter((g) => !gives?.includes(g));
  const { gives: _g, awaits: _a, original, moved: before, ...rest } = entry;
  const moved = entry.kind === 'delete' ? (before ?? links.moved) : undefined;
  return { ...rest, ...(gives ? { gives } : {}), ...(awaits?.length ? { awaits } : {}), ...(original && entry.kind !== 'delete' ? { original } : {}), ...(moved ? { moved } : {}) };
}

/** The changes `entry` has to wait for: those that bring what it takes away from elsewhere. */
export function heldBy(entry: OutboxEntry, entries: OutboxEntry[]): OutboxEntry[] {
  return entries.filter((e) => e.id !== entry.id && shares(entry.awaits, e.gives));
}

/**
 * `entries` once those in `going` are given up (`rest`), and the changes that
 * fall with them (`dropped`): those that only take away what they were to
 * bring, and so on from them. A change that waited for something else too,
 * which has arrived or still may, stays for that; so does an item the server
 * never had, which would be gone altogether.
 */
export function withoutChanges(going: OutboxEntry[], entries: OutboxEntry[]): { rest: OutboxEntry[]; dropped: OutboxEntry[] } {
  let rest = entries.filter((e) => !going.some((g) => g.id === e.id));
  const dropped: OutboxEntry[] = [];
  const next = [...going];
  for (let e = next.pop(); e; e = next.pop()) {
    // Not what another change that waits still brings.
    const lost = e.gives?.filter((g) => !rest.some((x) => x.gives?.includes(g)));
    if (!lost?.length) continue;
    rest = rest.flatMap((x) => {
      if (!shares(x.awaits, lost)) return [x];
      const awaits = x.awaits!.filter((g) => !lost.includes(g));
      if (x.kind === 'create' || awaits.length) return [{ ...x, awaits: awaits.length ? awaits : undefined }];
      dropped.push(x);
      next.push(x);
      return [];
    });
  }
  return { rest, dropped };
}

export type QueuedChange = { type: 'create' | 'update'; data: string; etag?: string } | { type: 'delete'; etag?: string };

interface OutboxStore {
  entries: OutboxEntry[];
  /** Set once the copy on disk was read (or found missing). */
  loaded: boolean;
}

export const useOutbox = create<OutboxStore>(() => ({ entries: [], loaded: false }));

let writeChain: Promise<unknown> = Promise.resolve();
let loadPromise: Promise<void> | null = null;

/**
 * The copy on disk could not be read at start. Unreadable is not empty: it
 * may hold changes made before, so it is not written over until it has been
 * read and merged with what was queued since (`mergeStored`).
 */
let unreadable = false;

function validEntries(stored: OutboxEntry[]): OutboxEntry[] {
  return stored.filter((e) => e && typeof e.url === 'string' && typeof e.accountId === 'string' && ['create', 'update', 'delete'].includes(e.kind));
}

/**
 * What was on disk, first, then what is queued here. A change queued here
 * for an item the stored list also has a change of is folded into that one
 * (`fold`): the newer content, sent the way the older change has to be.
 */
function mergeStored(stored: OutboxEntry[], current: OutboxEntry[]): OutboxEntry[] {
  const out = stored.filter((e) => !current.some((x) => x.id === e.id || x.url === e.url));
  for (const x of current) {
    const older = stored.find((e) => e.url === x.url && e.id !== x.id);
    if (!older) {
      out.push(x);
      continue;
    }
    const both = foldEntry(older, x);
    if (both) out.push(both);
  }
  return out;
}

/** `x`, a change made after the one that waits as `older`, folded into it. */
function foldEntry(older: OutboxEntry, x: OutboxEntry): OutboxEntry | null {
  const folded = fold(older, x.kind === 'delete' ? { type: 'delete' } : { type: x.kind, data: x.data ?? '' }, x.at);
  if (!folded) return null;
  const keepConflict = folded.state === 'conflict' && x.state !== 'conflict';
  return {
    ...withLinks({ ...folded, original: folded.original ?? x.original, tried: union(folded.tried, x.tried) }, x),
    id: x.id,
    state: keepConflict ? folded.state : x.state,
    error: keepConflict ? folded.error : x.error,
    server: keepConflict ? folded.server : x.server,
  };
}

/** Reads the copy on disk that could not be read before; true once it has been (or never needed to be). */
async function readUnreadable(): Promise<boolean> {
  if (!unreadable) return true;
  const again = await loadQueue<OutboxEntry>();
  if (again === null) return false;
  unreadable = false;
  useOutbox.setState((s) => ({ entries: mergeStored(validEntries(again), s.entries) }));
  return true;
}

function persist(entries: OutboxEntry[], answered: OutboxEntry[] = []): Promise<void> {
  const next = writeChain.then(async () => {
    if (loadPromise) {
      await loadPromise.catch(() => {});
      entries = useOutbox.getState().entries;
    }
    if (unreadable) {
      // Still unreadable: the list stays in memory only, the copy on disk as it was.
      if (!(await readUnreadable())) return;
      entries = useOutbox.getState().entries;
    }
    await saveQueue(entries, answered);
    for (const note of answered) underWay.delete(note.id);
  });
  writeChain = next.catch((err) => console.warn('Could not save the changes waiting to sync', err));
  return next;
}

/**
 * The changes this page has on their way to a server, by id. Each is noted on
 * disk, as it would wait here, from the moment it is begun until it is
 * answered or waits in the list: an app stopped in between (swiped away while
 * a send hangs) would forget it otherwise.
 */
const underWay = new Set<string>();

/** Changes about to be sent; those of one edit together. Not waited for: it runs alongside the request. */
export function noteSending(notes: OutboxEntry[]): void {
  for (const note of notes) underWay.add(note.id);
  void saveSending(notes).catch((err) => console.warn('Could not note a change on its way', err));
}

/** Answered (or never sent after all). One that goes into the list instead is named to `setOutbox`: it must not be in neither. */
export function sendingDone(notes: OutboxEntry[]): void {
  for (const note of notes) underWay.delete(note.id);
  void deleteSending(notes).catch((err) => console.warn('Could not clear the note of a change', err));
}

/** `queued` once it is known that `note`, sent before it for the same item, got no answer: it may have arrived all the same. */
export function afterUnanswered(queued: OutboxEntry, note: OutboxEntry): OutboxEntry {
  const sent: Partial<OutboxEntry> = { stalled: true };
  sent.tried = union(union(note.tried, queued.tried), note.kind === 'delete' ? [] : [note.data ?? '']);
  if (note.kind === 'delete' && queued.kind !== 'delete') sent.remade = true;
  // The very one that was being sent from this list, changed since or not.
  if (queued.id === note.id) return { ...queued, ...sent };
  // Made behind it: it has to go the way that one had to.
  const kind = queued.kind === 'delete' ? 'delete' : note.kind === 'create' ? 'create' : 'update';
  return withLinks({ ...queued, kind, etag: note.etag, original: queued.original ?? note.original, ...sent }, note);
}

/** No send takes longer: the server's proxy gives up after 90 seconds. */
const LONGEST_SEND_MS = 120_000;

/**
 * Changes that were on their way when the app was stopped wait here from now
 * on; returns those. `later` is called when there may be more: with other
 * copies of the app possibly running (a browser without locks), a note is one
 * of theirs until it is older than any send.
 */
export async function takeCutOff(known: (note: OutboxEntry) => boolean, later: () => void): Promise<OutboxEntry[]> {
  // What waits is not known: a note may be older than a change that waits there. It stays for a later start.
  if (unreadable) return [];
  const age = (note: OutboxEntry) => Date.now() - note.at;
  const notes = validEntries(await loadSending<OutboxEntry>()).filter((note) => !underWay.has(note.id));
  const cutOff = notes.filter((note) => runsAlone() || age(note) < 0 || age(note) >= LONGEST_SEND_MS).sort((a, b) => a.at - b.at);
  const others = notes.filter((note) => !cutOff.includes(note));
  if (others.length) setTimeout(later, LONGEST_SEND_MS - Math.max(...others.map(age)));
  if (!cutOff.length) return [];
  let entries = outboxEntries();
  const taken = cutOff.filter(known);
  for (const url of new Set(taken.map((note) => note.url))) {
    const queued = entries.find((e) => e.url === url);
    // Changes of one item follow each other: an edit on its way, say, the delete of a move noted but not begun, one that waits.
    const all = [...taken.filter((note) => note.url === url), ...(queued ? [queued] : [])].sort((a, b) => a.at - b.at);
    let entry: OutboxEntry | null = null;
    for (const [i, change] of all.entries()) {
      if (!entry) entry = change === queued ? change : { ...change, stalled: true, tried: union(change.tried, change.data === undefined ? [] : [change.data]) };
      else entry = all[i - 1] === queued ? foldEntry(entry, change) : afterUnanswered(change, entry);
    }
    const now = entry ? [entry] : [];
    entries = queued ? entries.flatMap((e) => (e === queued ? now : [e])) : [...entries, ...now];
  }
  await setOutbox(entries, cutOff);
  return entries.filter((e) => taken.some((note) => note.url === e.url));
}

/** True while the copy on disk could not be read yet (see retryUnreadOutbox). */
export function outboxUnread(): boolean {
  return unreadable;
}

/**
 * Tries again to read a copy on disk that could not be read at start, and
 * merges it in (a sync asks before sending). Never rejects.
 */
export function retryUnreadOutbox(): Promise<void> {
  if (!unreadable) return Promise.resolve();
  const next = writeChain.then(async () => {
    if (await readUnreadable()) await saveQueue(useOutbox.getState().entries);
  });
  writeChain = next.catch((err) => console.warn('Could not save the changes waiting to sync', err));
  return next.catch(() => {});
}

export function outboxEntries(): OutboxEntry[] {
  return useOutbox.getState().entries;
}

/** `answered`: changes on their way that are done with, or in the list now (noteSending). */
export function setOutbox(entries: OutboxEntry[], answered?: OutboxEntry[]): Promise<void> {
  useOutbox.setState({ entries });
  return persist(entries, answered);
}

/** Reads the list from disk; what was queued before a restart waits again. */
export async function loadOutbox(): Promise<void> {
  let hadInMemory = false;
  const p = (async () => {
    const stored = await loadQueue<OutboxEntry>();
    if (stored === null) {
      unreadable = true;
      useOutbox.setState({ loaded: true });
      return;
    }
    unreadable = false;
    const valid = validEntries(stored);
    // Anything queued while loading is folded into what was on disk.
    useOutbox.setState((s) => {
      hadInMemory = s.entries.length > 0;
      return { entries: mergeStored(valid, s.entries), loaded: true };
    });
  })();
  loadPromise = p;
  try {
    await p;
  } finally {
    if (loadPromise === p) loadPromise = null;
  }
  if (hadInMemory) await persist(useOutbox.getState().entries).catch(() => {});
}

/** Changes of an account that the next sync sends. */
export function pendingFor(accountId: string): OutboxEntry[] {
  return outboxEntries().filter((e) => e.accountId === accountId && e.state === 'pending');
}

export function entryForUrl(url: string): OutboxEntry | undefined {
  return outboxEntries().find((e) => e.url === url);
}

/**
 * Folds a new change of an item into the one already waiting for it. Null:
 * the two cancel out (made here and deleted again before the server saw it;
 * one that was sent without an answer may have arrived, and is deleted there).
 * A conflict or failure stays one, with the newest local version.
 */
export function fold(waiting: OutboxEntry, change: QueuedChange, at: number): OutboxEntry | null {
  // A refused change the user edits again is theirs to send again: it is tried at the next sync (a conflict still needs a choice).
  const entry: OutboxEntry = waiting.state === 'failed' ? { ...waiting, state: 'pending', error: undefined } : waiting;
  if (change.type === 'delete') {
    // In conflict, the server has another item in its place: whether that goes too is still the user's to say.
    if (entry.kind === 'create' && !entry.stalled && !(entry.state === 'conflict' && entry.server)) return null;
    return { ...entry, kind: 'delete', data: undefined, at };
  }
  // Made again after a delete that is still waiting: the server still has the old version.
  const kind = entry.kind === 'create' ? 'create' : 'update';
  return { ...entry, kind, data: change.data, at, ...(entry.kind === 'delete' && entry.stalled ? { remade: true } : {}) };
}

let lastMade = 0;

/** Now, as the time of a change: never the same twice, as changes of one item are put in order by it. */
export function madeNow(): number {
  const now = Date.now();
  lastMade = Math.floor(lastMade) === now ? lastMade + 0.001 : now;
  return lastMade;
}

/** A new entry for a change of an item nothing waits for yet. */
export function newEntry(input: { accountId: string; calendarId: string; url: string; change: QueuedChange; baseEtag?: string; at: number }): OutboxEntry {
  const { change } = input;
  return {
    id: crypto.randomUUID(),
    accountId: input.accountId,
    calendarId: input.calendarId,
    url: input.url,
    kind: change.type,
    data: change.type === 'delete' ? undefined : change.data,
    etag: change.type === 'create' ? '' : (change.etag || input.baseEtag || ''),
    at: input.at,
    state: 'pending',
  };
}

/** Counts by state, for the status line. */
export function outboxCounts(entries: OutboxEntry[]): Record<OutboxState, number> {
  const counts: Record<OutboxState, number> = { pending: 0, conflict: 0, failed: 0 };
  for (const e of entries) counts[e.state] += 1;
  return counts;
}

type QueuedListener = (entry: OutboxEntry, stored: boolean) => void;
const queuedListeners = new Set<QueuedListener>();

/** Told whenever a change is kept for later instead of sent (for a one-time notice); `stored`: on disk, not in memory alone. */
export function onQueued(listener: QueuedListener): () => void {
  queuedListeners.add(listener);
  return () => void queuedListeners.delete(listener);
}

export function notifyQueued(entry: OutboxEntry, stored: boolean): void {
  for (const listener of [...queuedListeners]) {
    try {
      listener(entry, stored);
    } catch {
      /* a listener's failure is not the outbox's */
    }
  }
}
