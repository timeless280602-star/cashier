/**
 * Phase 8: the till's own storage (IndexedDB), so it keeps selling when the connection drops.
 *
 * - kv: the last menu, device and staff list the till saw online, the install prefix and receipt counter
 * - outbox: cash sales made offline, until the server has recorded them
 * - pins: an offline verifier for staff who signed in on this till (PBKDF2, see pin.ts)
 *
 * No library: a few promise helpers over the raw API are enough here.
 */
const DB_NAME = 'tenant-os-pos';
const DB_VERSION = 1;
export type Store = 'kv' | 'outbox' | 'pins';

let opening: Promise<IDBDatabase> | null = null;

export function idbAvailable() {
  return typeof indexedDB !== 'undefined';
}

function open(): Promise<IDBDatabase> {
  if (opening) return opening;
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'clientRef' });
      if (!db.objectStoreNames.contains('pins')) db.createObjectStore('pins', { keyPath: 'membershipId' });
    };
    req.onsuccess = () => {
      const db = req.result;
      // another tab upgraded the schema: let it, reopen next time
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
    req.onblocked = () => reject(new Error('Penyimpanan perangkat sedang dipakai tab lain'));
  });
  return opening;
}

const done = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/** Runs `f` in one transaction and resolves when it has committed (durable), not when the request succeeded. */
export async function tx<T>(stores: Store | Store[], mode: IDBTransactionMode, f: (t: IDBTransaction) => Promise<T> | T): Promise<T> {
  const db = await open();
  const t = db.transaction(stores, mode, { durability: 'strict' } as IDBTransactionOptions);
  const committed = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onabort = () => reject(t.error ?? new Error('Transaksi penyimpanan dibatalkan'));
    t.onerror = () => reject(t.error);
  });
  const out = await f(t);
  await committed;
  return out;
}

export const idb = {
  get: <T>(store: Store, key: IDBValidKey) => tx(store, 'readonly', (t) => done(t.objectStore(store).get(key)) as Promise<T | undefined>),
  all: <T>(store: Store) => tx(store, 'readonly', (t) => done(t.objectStore(store).getAll()) as Promise<T[]>),
  put: (store: Store, value: unknown, key?: IDBValidKey) => tx(store, 'readwrite', (t) => done(t.objectStore(store).put(value, key)).then(() => undefined)),
  del: (store: Store, key: IDBValidKey) => tx(store, 'readwrite', (t) => done(t.objectStore(store).delete(key)).then(() => undefined)),
  clear: (store: Store) => tx(store, 'readwrite', (t) => done(t.objectStore(store).clear()).then(() => undefined)),
  req: done,
};

/** Values that only matter as a cache: a failure (private mode, storage full) never stops the till. */
export async function cacheGet<T>(key: string): Promise<T | undefined> {
  if (!idbAvailable()) return undefined;
  try {
    return await idb.get<T>('kv', key);
  } catch {
    return undefined;
  }
}
export async function cachePut(key: string, value: unknown) {
  if (!idbAvailable()) return;
  try {
    await idb.put('kv', value, key);
  } catch {
    /* cache only */
  }
}
