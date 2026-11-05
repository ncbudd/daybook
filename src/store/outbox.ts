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
import { loadQueue, saveQueue } from '@/lib/storage';

export type OutboxState = 'pending' | 'conflict' | 'failed';

export interface OutboxEntry {
  id: string;
  accountId: string;
  calendarId: string;
  url: string;
  kind: 'create' | 'update' | 'delete';
  /** The item as saved here (create, update). */
  data?: string;
  /** The version on the server this change started from; empty for a create. */
  etag: string;
  /** When the change was last made. */
  at: number;
  state: OutboxState;
  /** Why the server refused it (`failed`). */
  error?: string;
  /** For a conflict: the server's version now; null when it was deleted there. */
  server?: { etag: string; data: string } | null;
}

export type QueuedChange = { type: 'create' | 'update'; data: string; etag?: string } | { type: 'delete'; etag?: string };

interface OutboxStore {
  entries: OutboxEntry[];
  /** Set once the copy on disk was read (or found missing). */
  loaded: boolean;
}

export const useOutbox = create<OutboxStore>(() => ({ entries: [], loaded: false }));

let writeChain: Promise<unknown> = Promise.resolve();

function persist(entries: OutboxEntry[]): Promise<void> {
  const next = writeChain.then(() => saveQueue(entries));
  writeChain = next.catch((err) => console.warn('Could not save the changes waiting to sync', err));
  return next;
}

export function outboxEntries(): OutboxEntry[] {
  return useOutbox.getState().entries;
}

export function setOutbox(entries: OutboxEntry[]): Promise<void> {
  useOutbox.setState({ entries });
  return persist(entries);
}

/** Reads the list from disk; what was queued before a restart waits again. */
export async function loadOutbox(): Promise<void> {
  const stored = await loadQueue<OutboxEntry>();
  const valid = (stored ?? []).filter((e) => e && typeof e.url === 'string' && typeof e.accountId === 'string' && ['create', 'update', 'delete'].includes(e.kind));
  // Anything queued while loading comes after what was there.
  useOutbox.setState((s) => ({ entries: [...valid, ...s.entries.filter((e) => !valid.some((v) => v.id === e.id))], loaded: true }));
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
 * the two cancel out (made here and deleted again before the server saw it).
 * A conflict or failure stays one, with the newest local version.
 */
export function fold(entry: OutboxEntry, change: QueuedChange, at: number): OutboxEntry | null {
  if (change.type === 'delete') {
    if (entry.kind === 'create') return null;
    return { ...entry, kind: 'delete', data: undefined, at };
  }
  // Made again after a delete that is still waiting: the server still has the old version.
  const kind = entry.kind === 'create' ? 'create' : 'update';
  return { ...entry, kind, data: change.data, at };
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

const queuedListeners = new Set<(entry: OutboxEntry) => void>();

/** Told whenever a change is kept for later instead of sent (for a one-time notice). */
export function onQueued(listener: (entry: OutboxEntry) => void): () => void {
  queuedListeners.add(listener);
  return () => void queuedListeners.delete(listener);
}

export function notifyQueued(entry: OutboxEntry): void {
  for (const listener of [...queuedListeners]) {
    try {
      listener(entry);
    } catch {
      /* a listener's failure is not the outbox's */
    }
  }
}
