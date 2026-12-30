/**
 * The device side of logging: state from the device store, saving changes,
 * and the sync loop with the log service. The view is the confirmed file plus
 * the outbox (plus the draft, which the training page reads directly).
 *
 * Gym-safe 401 handling: a 401 never deletes outbox records or drafts, pauses
 * the retry timer immediately (no background polling / rate-limit storm) and
 * notifies auth state without opening any modal overlay.
 */
import { auth, markExpired } from './auth.svelte';
import { i18n } from './i18n';
import { applyRecords, revisionOf, type LogRecord } from './records';
import { clearDeviceData, commit, loadState, type Change, type OutboxItem, type StoredRejected } from './store';
import { canReplace, containsAll, firstBatch, looksRestored, recoveryRecords } from './sync';
import { buildExport, readBackup, type Draft, type RejectedItem } from './training';
import type { RawData } from './types';

const DATA_URL = '/data/trainingsdaten.json';
const HEALTH_URL = '/api/health';
const RECORDS_URL = '/api/records';
const TIMEOUT_MS = 8000;
const POST_TIMEOUT_MS = 20_000;
/** Retries while records are unsent and the app is visible: 2 s, 4 s, … up to a minute. */
const MAX_BACKOFF_MS = 60_000;
const LOCK = 'fitness-dash-sync';

export class HttpStatusError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

class Device {
  ready = $state(false);
  confirmed = $state.raw<string | null>(null);
  outbox = $state.raw<OutboxItem[]>([]);
  rejected = $state.raw<StoredRejected[]>([]);
  draft = $state.raw<Draft | null>(null);
  logging = $state(false);
  restored = $state(false);
  /** null while unknown or not asked yet. */
  persisted = $state<boolean | null>(null);
  syncing = $state(false);
  /** The device store failed: shown as an error, never as success. */
  storeError = $state<string | null>(null);
  /** Why the last send failed, while records are waiting. */
  sendError = $state<string | null>(null);

  /** Raw text of the view: the confirmed file with the unsent records applied. */
  view = $derived.by(() => {
    if (this.confirmed === null) return null;
    if (this.outbox.length === 0) return this.confirmed;
    const { file } = applyRecords(JSON.parse(this.confirmed) as object, this.outbox.map((o) => o.record));
    return JSON.stringify(file);
  });

  /** Outbox, rejected list or draft hold something: their controls stay visible, also without the log service. */
  hasLocalData = $derived(this.outbox.length > 0 || this.rejected.length > 0 || this.draft !== null);
}

export const device = new Device();

let backoff = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let localLock: Promise<unknown> = Promise.resolve();

function stopRetry() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  backoff = 0;
}

/** One sync loop at a time, also across tabs; plain-HTTP test instances have no navigator.locks. */
function withLock<T>(task: () => Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request(LOCK, task) as Promise<T>;
  const run = localLock.then(task, task);
  localLock = run.catch(() => {});
  return run;
}

async function reload() {
  const state = await loadState();
  device.confirmed = state.confirmed;
  device.outbox = state.outbox;
  device.rejected = state.rejected;
  device.draft = state.draft;
  device.logging = state.logging;
  device.restored = state.restored;
}

/** Commits a change to the device store and shows the stored state. Throws when the store fails. */
export async function save(change: Change): Promise<void> {
  try {
    await commit(change);
    device.storeError = null;
  } catch (e) {
    device.storeError = i18n.t.errors.storeSaveFailed;
    throw e;
  } finally {
    await reload().catch(() => {});
  }
}

/** Saves records (and optionally the draft) in one transaction, then sends them (unless session expired). */
export async function record(records: LogRecord[], draft?: Draft | null): Promise<void> {
  await save({ enqueue: records, ...(draft !== undefined && { set: { draft: draft === null ? null : $state.snapshot(draft) } }) });
  if (!auth.expired) void sync();
}

export async function saveDraft(draft: Draft): Promise<void> {
  await save({ set: { draft: $state.snapshot(draft) } });
}

export async function init(): Promise<void> {
  try {
    await reload();
  } catch {
    device.storeError = i18n.t.errors.storeUnavailable;
  }
  device.ready = true;
  if (navigator.storage?.persisted) device.persisted = await navigator.storage.persisted().catch(() => null);
}

/** Clears IndexedDB training caches/outbox/draft on confirmed logout. */
export async function clearLocalData(): Promise<void> {
  stopRetry();
  device.sendError = null;
  await withLock(async () => {
    await clearDeviceData();
    await reload();
  });
}

/** Asks for persistent storage once logging is on, so the browser does not clear unsent records. */
async function askPersist() {
  if (device.persisted || !navigator.storage?.persist) return;
  device.persisted = await navigator.storage.persist().catch(() => false);
}

/** Logging is switched on for this origin once the log service answered; it then stays on, also offline. */
export async function checkHealth(): Promise<boolean> {
  try {
    const res = await fetch(HEALTH_URL, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = res.ok ? await res.json() : null;
    const healthy = body?.status === 'ok';
    if (healthy && !device.logging) await save({ set: { logging: true } });
    if (healthy || device.logging) void askPersist();
    return healthy;
  } catch {
    return false;
  }
}

function parsed(text: string | null): RawData | null {
  return text === null ? null : (JSON.parse(text) as RawData);
}

/**
 * Fetches the server file. Without the log service (an old deployment) it
 * simply becomes the confirmed file. With it, the replace rule decides; a file
 * that lost data raises the "server restored" warning.
 */
export async function refresh(): Promise<void> {
  await withLock(async () => {
    const res = await fetch(DATA_URL, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new HttpStatusError(res.status);
    const text = await res.text();
    const file = JSON.parse(text) as RawData;
    const confirmed = parsed(device.confirmed);
    if (!device.logging) {
      if (text !== device.confirmed) await save({ set: { confirmed: text } });
      return;
    }
    if (device.outbox.length === 0 && canReplace(confirmed, file)) await save({ set: { confirmed: text } });
    else if (looksRestored(confirmed, file) && !device.restored) await save({ set: { restored: true } });
  });
}

type PostResult = { status: 'ok'; results: { status: string; reason?: string }[]; file: RawData } | { status: 'restored' };

async function post(records: LogRecord[], recovery: boolean): Promise<PostResult> {
  const res = await fetch(RECORDS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base_revision: revisionOf(parsed(device.confirmed)), records, ...(recovery && { recovery }) }),
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  });
  if (res.status === 409) return { status: 'restored' };
  if (!res.ok) throw new HttpStatusError(res.status);
  const body = await res.json();
  if (!Array.isArray(body.results) || body.results.length !== records.length || typeof body.file !== 'object') {
    throw new Error('unexpected answer');
  }
  return { status: 'ok', results: body.results, file: body.file };
}

function scheduleRetry() {
  if (retryTimer || auth.expired || document.visibilityState !== 'visible') return;
  backoff = Math.min(MAX_BACKOFF_MS, backoff ? backoff * 2 : 2000);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void sync();
  }, backoff);
}

/**
 * Sends the outbox, oldest first, one batch in flight. Stores the answer, removes
 * the acknowledged records and moves rejected ones in one transaction.
 * Pauses immediately on 401 without dropping local records or opening an overlay.
 */
export async function sync(): Promise<void> {
  if (!device.logging || device.restored || device.outbox.length === 0 || device.syncing || auth.expired) return;
  device.syncing = true;
  try {
    await withLock(async () => {
      while (device.outbox.length > 0 && !device.restored && !auth.expired) {
        const batch = firstBatch(device.outbox);
        const answer = await post(
          batch.map((b) => b.record),
          false,
        );
        if (answer.status === 'restored') {
          await save({ set: { restored: true } });
          break;
        }
        const acknowledge: number[] = [];
        const reject: { id: number; reason: string }[] = [];
        answer.results.forEach((r, i) => {
          if (r.status === 'rejected') reject.push({ id: batch[i].id, reason: r.reason ?? 'abgelehnt' });
          else acknowledge.push(batch[i].id);
        });
        const confirmed = parsed(device.confirmed);
        if (canReplace(confirmed, answer.file)) {
          await save({ acknowledge, reject, set: { confirmed: JSON.stringify(answer.file) } });
        } else if (!looksRestored(confirmed, answer.file)) {
          // The batch changed nothing (every record refused): keep the confirmed file.
          await save({ acknowledge, reject });
        } else {
          // The server lost data: keep the confirmed file and every unsent record; the recovery sends them again.
          await save({ set: { restored: true } });
        }
      }
    });
    stopRetry();
    device.sendError = null;
  } catch (e) {
    if (e instanceof HttpStatusError && e.status === 401) {
      // Gym-safe: pause retries immediately, preserve outbox/draft, never pop a modal.
      stopRetry();
      device.sendError = null;
      markExpired(false);
    } else {
      device.sendError = e instanceof HttpStatusError && e.status === 503 ? i18n.t.errors.serverCannotSave : i18n.t.errors.noConnection;
      scheduleRetry();
    }
  } finally {
    device.syncing = false;
  }
}

/**
 * After a server restore: sends everything the server lacks from the confirmed
 * file as recovery batches, then the outbox as usual.
 */
export async function recover(): Promise<void> {
  if (device.syncing) return;
  device.syncing = true;
  try {
    await withLock(async () => {
      const res = await fetch(DATA_URL, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new HttpStatusError(res.status);
      let server = (await res.json()) as RawData;
      const confirmed = parsed(device.confirmed);
      if (!confirmed) return;
      let pending = recoveryRecords(confirmed, server).map((record, id) => ({ id, record }));
      const refused: RejectedItem[] = [];
      while (pending.length > 0) {
        const batch = firstBatch(pending);
        const answer = await post(
          batch.map((b) => b.record),
          true,
        );
        if (answer.status !== 'ok') throw new Error('recovery refused');
        answer.results.forEach((r, i) => r.status === 'rejected' && refused.push({ record: batch[i].record, reason: r.reason ?? 'abgelehnt' }));
        server = answer.file;
        pending = pending.slice(batch.length);
      }
      // The server now holds everything recoveryRecords compared, whatever its revision; refused records stay visible.
      await save({
        addRejected: refused,
        ...(containsAll(confirmed, server) && { set: { confirmed: JSON.stringify(server), restored: null } }),
      });
    });
    device.sendError = null;
  } catch (e) {
    if (e instanceof HttpStatusError && e.status === 401) {
      stopRetry();
      markExpired(false);
    } else {
      device.sendError = i18n.t.errors.recoverFailed;
    }
  } finally {
    device.syncing = false;
  }
  if (!auth.expired) void sync();
}

/** A trainingsdaten.json with everything this device knows, for download. */
export function exportText(now: Date): string | null {
  const base = device.confirmed !== null ? (JSON.parse(device.confirmed) as object) : null;
  if (!base) return null;
  const file = buildExport(
    base,
    device.outbox.map((o) => o.record),
    device.rejected.map(({ record, reason }) => ({ record, reason })),
    device.draft,
    now,
  );
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** Restores the rejected records and the draft from an exported file. Returns what was taken over. */
export async function importText(text: string): Promise<{ rejected: number; draft: boolean }> {
  const backup = readBackup(JSON.parse(text));
  if (!backup) throw new Error(i18n.t.more.importNoBackup);
  const draft = backup.draft && !device.draft ? backup.draft : null;
  await save({ addRejected: backup.rejected, ...(draft && { set: { draft } }) });
  return { rejected: backup.rejected.length, draft: draft !== null };
}

/** Wires the sync triggers: coming online, the app becoming visible. */
export function watch(): () => void {
  const kick = () => {
    if (auth.expired) return;
    backoff = 0;
    void sync();
  };
  const onVisible = () => document.visibilityState === 'visible' && kick();
  window.addEventListener('online', kick);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    stopRetry();
    window.removeEventListener('online', kick);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
