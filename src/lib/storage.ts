// Persistent storage for calendar object data (IndexedDB). Raw ICS can easily
// reach megabytes, which is why it does not live in localStorage.
import { del, delMany, get, getMany, keys, promisifyRequest, set, setMany } from 'idb-keyval';
import type { RawObject } from './ical/parse';
import { createManagedStore } from './idbStore';
import { tabIsCurrent } from './tabs';
import { isEphemeral, registerWipeHook } from '@/daybook/device';

// Daybook: a "not my device" sign-in keeps calendar data in memory only.
const managed = typeof indexedDB !== 'undefined' && !isEphemeral() ? createManagedStore('calendar', 'objects') : undefined;
const store = managed?.use;
if (managed) registerWipeHook(() => managed.clearAndClose());

/**
 * The stored objects of a calendar, or `null` when they could not be read.
 * The difference matters: an empty answer may be written over, an unknown
 * one may not.
 */
export async function loadObjects(calendarId: string): Promise<RawObject[] | null> {
  if (!store) return [];
  try {
    return (await get<RawObject[]>(calendarId, store)) ?? [];
  } catch (err) {
    console.warn('IndexedDB read failed', err);
    return null;
  }
}

/**
 * Rejects when the write fails (a full disk, mostly), so that a caller for
 * whom this is the only copy can say so. Without IndexedDB there is nothing
 * to write to and the data lives for the session only.
 */
export async function saveObjects(calendarId: string, objects: RawObject[]): Promise<void> {
  // A tab whose accounts are out of date would put back what another tab
  // took away with an account; it is about to load the device's data again.
  if (!store || !tabIsCurrent()) return;
  await set(calendarId, objects, store);
}

/**
 * Daybook: the changes waiting to sync (store/outbox.ts), under a key with no
 * `|`, so it is never taken for a calendar. Null when it could not be read.
 */
const QUEUE_KEY = 'outbox';

export async function loadQueue<T>(): Promise<T[] | null> {
  if (!store) return [];
  try {
    const value = await get<T[]>(QUEUE_KEY, store);
    return Array.isArray(value) ? value : [];
  } catch (err) {
    console.warn('IndexedDB read failed', err);
    return null;
  }
}

/** `answered`: notes of changes on their way (below) that go with the same write, both or neither. */
export async function saveQueue<T>(entries: T[], answered: Sending[] = []): Promise<void> {
  if (!store || !tabIsCurrent()) return;
  await store('readwrite', (s) => {
    s.put(entries, QUEUE_KEY);
    for (const note of answered) s.delete(sendingKey(note));
    return promisifyRequest(s.transaction);
  });
}

/**
 * Daybook: changes on their way to a server (store/outbox.ts), each under a
 * key of its own, so that two tabs never write over each other's. No `|` here
 * either.
 */
type Sending = { id: string; accountId: string };
const SENDING = 'sending:';
const sendingKey = (note: Sending) => `${SENDING}${note.accountId}:${note.id}`;

/** All of them or none: half a move on disk could cost the item. */
export async function saveSending(notes: Sending[]): Promise<void> {
  if (!store || !notes.length || !tabIsCurrent()) return;
  await setMany(
    notes.map((note) => [sendingKey(note), note]),
    store,
  );
}

export async function deleteSending(notes: Sending[]): Promise<void> {
  if (!store || !notes.length) return;
  await delMany(notes.map(sendingKey), store);
}

/** Those of an account that goes. Never rejects. */
export const deleteSendingOf = (accountId: string): Promise<void> => deleteObjectsWithPrefix(`${SENDING}${accountId}:`);

export async function loadSending<T>(): Promise<T[]> {
  if (!store) return [];
  const all = (await keys<IDBValidKey>(store)).filter((k) => typeof k === 'string' && k.startsWith(SENDING));
  return all.length ? (await getMany<T>(all, store)).filter((note): note is Awaited<T> & T => !!note) : [];
}

/** Daybook: a small value of its own under `key` (no `|`): the contacts cache. Null when it cannot be read. */
export async function loadValue<T>(key: string): Promise<T | null> {
  if (!store) return null;
  try {
    return ((await get<T>(key, store)) ?? null) as T | null;
  } catch (err) {
    console.warn('IndexedDB read failed', err);
    return null;
  }
}

export async function saveValue<T>(key: string, value: T): Promise<void> {
  if (!store || !tabIsCurrent()) return;
  await set(key, value, store);
}

/** Never rejects: by the time this runs, the thing it cleans up after is done. */
export async function deleteObjects(calendarId: string): Promise<void> {
  if (!store) return;
  try {
    await del(calendarId, store);
  } catch (err) {
    console.warn('IndexedDB delete failed', err);
  }
}

/** Removes everything stored under ids that start with `prefix` (an account's calendars). Never rejects. */
export async function deleteObjectsWithPrefix(prefix: string): Promise<void> {
  if (!store) return;
  try {
    const all = await keys<IDBValidKey>(store);
    await delMany(
      all.filter((k) => typeof k === 'string' && k.startsWith(prefix)),
      store,
    );
  } catch (err) {
    console.warn('IndexedDB delete failed', err);
  }
}
