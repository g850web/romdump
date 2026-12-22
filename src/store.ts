// What came, kept in the browser (IndexedDB), so that the work can stop and go on later. It takes the place of the
// folder received/*.hex of the Windows app. Each record is one accepted transfer as it came, with the unit it was
// taken as (needed for a transfer without a tag, from an imported file).
import { Unit } from "./core/session";

export interface Kept { id?: number; model: string; unit: Unit; raw: string; time: number }

const NAME = "g850-romdump", STORE = "received";

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true }).createIndex("model", "model");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(d => new Promise<T>((resolve, reject) => {
    const tx = d.transaction(STORE, mode);
    const request = work(tx.objectStore(STORE));
    tx.oncomplete = () => { d.close(); resolve(request.result); };
    tx.onerror = tx.onabort = () => { d.close(); reject(tx.error ?? request.error); };
  }));
}

export const keep = (k: Kept): Promise<IDBValidKey> => run("readwrite", s => s.add(k));

/** The transfers kept for a model, in the order they came. */
export const keptFor = async (model: string): Promise<Kept[]> =>
  ((await run("readonly", s => s.index("model").getAll(model))) as Kept[]).sort((a, b) => a.id! - b.id!);

export async function forget(model: string): Promise<void> {
  const keys = await run("readonly", s => s.index("model").getAllKeys(model));
  await run("readwrite", s => { let last!: IDBRequest; for (const k of keys) last = s.delete(k); return last ?? s.count(); });
}
