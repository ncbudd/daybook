// Managed IndexedDB store compatible with idb-keyval's UseStore.
// Unlike idb-keyval's createStore, this closes its connection on `versionchange`
// and exposes `clearAndClose()` so `wipeLocalData()` never blocks on `deleteDatabase`.
import { promisifyRequest, type UseStore } from 'idb-keyval';

export interface ManagedStore {
  use: UseStore;
  clearAndClose: () => Promise<void>;
}

export function createManagedStore(dbName: string, storeName: string): ManagedStore {
  let dbp: Promise<IDBDatabase> | undefined;

  const reset = () => {
    dbp = undefined;
  };

  const getDB = (): Promise<IDBDatabase> => {
    if (dbp) return dbp;
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(dbName);
    } catch (err) {
      return Promise.reject(err);
    }
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) {
        request.result.createObjectStore(storeName);
      }
    };
    const opening = promisifyRequest(request);
    dbp = opening;
    opening.then(
      (db) => {
        db.onclose = () => {
          if (dbp === opening) reset();
        };
        db.onversionchange = () => {
          db.close();
          if (dbp === opening) reset();
        };
      },
      () => {
        if (dbp === opening) reset();
      },
    );
    return opening;
  };

  const use: UseStore = (txMode, callback) =>
    getDB().then((db) => callback(db.transaction(storeName, txMode).objectStore(storeName)));

  const clearAndClose = async (): Promise<void> => {
    const current = dbp;
    if (!current) return;
    reset();
    try {
      const db = await current;
      try {
        if (db.objectStoreNames.contains(storeName)) {
          const tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).clear();
          await promisifyRequest(tx);
        }
      } catch {
        /* best effort clear */
      }
      try {
        db.close();
      } catch {
        /* already closed */
      }
    } catch {
      /* failed to open */
    }
  };

  return { use, clearAndClose };
}
