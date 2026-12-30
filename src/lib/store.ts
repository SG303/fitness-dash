/**
 * The device store in IndexedDB: the last confirmed server file (raw JSON
 * text, never parsed and rebuilt), the outbox of unsent records, the list of
 * rejected records, the draft of the active workout and a few flags. Every
 * change that must not be half done is one transaction.
 */
import type { LogRecord } from './records';
import type { Draft, RejectedItem } from './training';

const DB_NAME = 'fitness-dash';
const VERSION = 1;

export interface OutboxItem {
  id: number;
  record: LogRecord;
}

export interface StoredRejected extends RejectedItem {
  id: number;
}

export interface DeviceState {
  /** Raw text of the last confirmed trainingsdaten.json. */
  confirmed: string | null;
  outbox: OutboxItem[];
  rejected: StoredRejected[];
  draft: Draft | null;
  /** The log service answered here once: logging stays on, also offline. */
  logging: boolean;
  /** The server lost data (restored from a backup); cleared by a successful recovery. */
  restored: boolean;
}

type Key = 'confirmed' | 'draft' | 'logging' | 'restored';

let opening: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('state');
      d.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
      d.createObjectStore('rejected', { keyPath: 'id', autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });

const result = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

export async function loadState(): Promise<DeviceState> {
  const tx = (await db()).transaction(['state', 'outbox', 'rejected'], 'readonly');
  const state = tx.objectStore('state');
  const [confirmed, draft, logging, restored, outbox, rejected] = await Promise.all([
    result(state.get('confirmed')),
    result(state.get('draft')),
    result(state.get('logging')),
    result(state.get('restored')),
    result(tx.objectStore('outbox').getAll()),
    result(tx.objectStore('rejected').getAll()),
  ]);
  return {
    confirmed: confirmed ?? null,
    draft: draft ?? null,
    logging: logging === true,
    restored: restored === true,
    outbox,
    rejected,
  };
}

export interface Change {
  /** Records to append to the outbox, in order. */
  enqueue?: LogRecord[];
  /** Outbox items the server acknowledged (accepted or duplicate). */
  acknowledge?: number[];
  /** Outbox items the server rejected, moved to the rejected list. */
  reject?: { id: number; reason: string }[];
  /** Rejected records to add (import). */
  addRejected?: RejectedItem[];
  /** New values for the state keys; null deletes. */
  set?: Partial<Record<Key, unknown>>;
}

/** Applies a change in one transaction: all of it or nothing. */
export async function commit(change: Change): Promise<void> {
  const tx = (await db()).transaction(['state', 'outbox', 'rejected'], 'readwrite');
  const outbox = tx.objectStore('outbox');
  const rejected = tx.objectStore('rejected');
  const state = tx.objectStore('state');
  for (const record of change.enqueue ?? []) outbox.add({ record });
  for (const id of change.acknowledge ?? []) outbox.delete(id);
  for (const { id, reason } of change.reject ?? []) {
    const req = outbox.get(id);
    req.onsuccess = () => {
      if (!req.result) return;
      rejected.add({ record: (req.result as OutboxItem).record, reason });
      outbox.delete(id);
    };
  }
  for (const item of change.addRejected ?? []) rejected.add({ record: item.record, reason: item.reason });
  for (const [key, value] of Object.entries(change.set ?? {})) {
    if (value === null || value === undefined) state.delete(key);
    else state.put(value, key);
  }
  await done(tx);
}

/** Clears cached server data, outbox, rejected list and draft in one transaction (used on logout). */
export async function clearDeviceData(): Promise<void> {
  const tx = (await db()).transaction(['state', 'outbox', 'rejected'], 'readwrite');
  const state = tx.objectStore('state');
  state.delete('confirmed');
  state.delete('draft');
  state.delete('restored');
  tx.objectStore('outbox').clear();
  tx.objectStore('rejected').clear();
  await done(tx);
}
