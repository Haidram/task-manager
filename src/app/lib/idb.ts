/**
 * Minimal IndexedDB key-value store for the offline copy of a workspace (one record per signed-in user).
 * IndexedDB is asynchronous and holds far more than localStorage's ~5 MB, so large workspaces load without
 * blocking the page. Every function resolves to null/false instead of throwing when IndexedDB is unavailable
 * (some private modes); the app then works from memory and the server.
 */

const DB_NAME = 'task-manager';
const STORE = 'workspaces';
let opening: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | undefined): Promise<T | null> {
  return open().then(
    (db) =>
      new Promise((resolve) => {
        if (!db) return resolve(null);
        try {
          const tx = db.transaction(STORE, mode);
          const req = fn(tx.objectStore(STORE));
          tx.oncomplete = () => resolve(req ? (req.result ?? null) : null);
          tx.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

export const idbGet = <T>(key: string) => run<T>('readonly', (s) => s.get(key) as IDBRequest<T>);
export const idbPut = (key: string, value: unknown) => run('readwrite', (s) => s.put(value, key)).then(() => true);
export const idbDelete = (key: string) => run('readwrite', (s) => s.delete(key)).then(() => true);
