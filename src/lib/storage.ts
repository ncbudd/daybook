// Persistent storage for calendar object data (IndexedDB). Raw ICS can easily
// reach megabytes, which is why it does not live in localStorage.
import { del, delMany, get, keys, set } from 'idb-keyval';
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

export async function saveQueue<T>(entries: T[]): Promise<void> {
  if (!store || !tabIsCurrent()) return;
  await set(QUEUE_KEY, entries, store);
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
