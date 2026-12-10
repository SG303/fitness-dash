/**
 * Pure rules of the client sync: when a server file may replace the confirmed
 * one, how the outbox is cut into batches, and what a recovery sends to a
 * server that was restored from a backup.
 */
import {
  MAX_BATCH_BYTES,
  MAX_BATCH_RECORDS,
  isUuid,
  nextTimestamp,
  own,
  revisionOf,
  type EntryRecord,
  type LogRecord,
  type SessionRecord,
} from './records';
import type { RawData, RawEntry } from './types';

type FileLike = Pick<RawData, 'sessions' | 'performance_entries'> & Partial<RawData>;

/** Room for the envelope around the records. */
const ENVELOPE_BYTES = 1024;

/** Whether `candidate` holds every session and entry of `confirmed`. */
export function containsAll(confirmed: FileLike, candidate: FileLike): boolean {
  const entries = new Set(candidate.performance_entries.map((e) => e.entry_id));
  return (
    Object.keys(confirmed.sessions).every((id) => Object.hasOwn(candidate.sessions, id)) &&
    confirmed.performance_entries.every((e) => entries.has(e.entry_id))
  );
}

/**
 * One rule for GET and POST answers: a server file replaces the confirmed one
 * only if its revision is not lower and it lost nothing. With one writer device
 * and append-only entries, every legitimate file passes; an equal revision
 * happens when a batch changed nothing, or after a restore from this phone's
 * own export, which holds everything the phone had.
 */
export function canReplace(confirmed: FileLike | null, candidate: FileLike): boolean {
  if (!confirmed) return true;
  return revisionOf(candidate) >= revisionOf(confirmed) && containsAll(confirmed, candidate);
}

/** Whether a fetched file shows that the server lost data (restored from a backup). */
export function looksRestored(confirmed: FileLike | null, candidate: FileLike): boolean {
  if (!confirmed) return false;
  return revisionOf(candidate) < revisionOf(confirmed) || !containsAll(confirmed, candidate);
}

const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** The first batch of the outbox: as many records in order as fit the count and byte limits. */
export function firstBatch<T extends { record: LogRecord }>(items: T[], maxBytes = MAX_BATCH_BYTES - ENVELOPE_BYTES): T[] {
  const batch: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const s = size(item.record) + 1;
    if (batch.length > 0 && (batch.length >= MAX_BATCH_RECORDS || bytes + s > maxBytes)) break;
    batch.push(item);
    bytes += s;
  }
  return batch;
}

function sessionRecord(session: RawData['sessions'][string], status: SessionRecord['status'], updatedAt: string): SessionRecord {
  return {
    type: 'session',
    session_id: session.session_id,
    plan: session.plan,
    workout_date: session.workout_date ?? '',
    started_at: session.started_at ?? null,
    ended_at: session.ended_at ?? null,
    status,
    updated_at: updatedAt,
  };
}

function entryRecord(e: RawEntry): EntryRecord {
  return {
    type: 'entry',
    entry_id: e.entry_id,
    session_id: e.session_id ?? '',
    workout_date: e.workout_date ?? '',
    plan: e.plan,
    exercise_id: e.exercise_id,
    exercise_name: e.exercise_name,
    plan_position: e.plan_position,
    entry_type: e.entry_type as EntryRecord['entry_type'],
    sets: e.sets,
    corrects_entry_id: e.corrects_entry_id ?? null,
  };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Everything the confirmed file has and the restored server lacks, as records
 * in dependency order: sessions, entries in correction-chain order, session
 * ends and retractions, comments, plans. Records from before the app (Hermes
 * IDs that are no UUIDs) cannot be recreated and are left out; the export
 * keeps them.
 */
export function recoveryRecords(confirmed: RawData, server: RawData, now = Date.now()): LogRecord[] {
  const starts: LogRecord[] = [];
  const finals: LogRecord[] = [];
  for (const [id, s] of Object.entries(confirmed.sessions)) {
    if (!s.updated_at) continue;
    const there = own(server.sessions, id);
    const fields = (x: typeof s) => [x.plan, x.workout_date, x.started_at ?? null, x.ended_at ?? null, x.status, x.updated_at];
    if (there && sameJson(fields(there), fields(s))) continue;
    if (!there && !isUuid(id)) continue;
    const status = s.status as SessionRecord['status'];
    if (status === 'retracted') {
      // Entries need a session that is not retracted: create it first, retract it after them.
      if (!there) starts.push(sessionRecord(s, 'completed', new Date(Date.parse(s.updated_at) - 1).toISOString()));
      finals.push(sessionRecord(s, status, s.updated_at));
    } else {
      starts.push(sessionRecord(s, status, s.updated_at));
    }
  }
  const known = new Set(server.performance_entries.map((e) => e.entry_id));
  // The file keeps entries in the order they were written, so corrections follow what they correct.
  const entries = confirmed.performance_entries.filter((e) => !known.has(e.entry_id) && isUuid(e.entry_id)).map(entryRecord);

  const comments: LogRecord[] = [];
  for (const [id, c] of Object.entries(confirmed.exercise_comments ?? {})) {
    const there = own(server.exercise_comments, id);
    if (there && there.text === c.text && there.updated_at === c.updated_at) continue;
    comments.push({ type: 'comment', exercise_id: id, text: c.text, updated_at: c.updated_at || nextTimestamp(null, now) });
  }

  const plans: LogRecord[] = [];
  for (const [key, p] of Object.entries(confirmed.plans ?? {})) {
    if (!p.updated_at) continue;
    const there = server.plans ? own(server.plans, key) : undefined;
    if (there && sameJson([there.exercises, there.removed, there.updated_at], [p.exercises, p.removed, p.updated_at])) continue;
    plans.push({ type: 'plan', plan: key, exercises: p.exercises, removed: p.removed, updated_at: p.updated_at });
  }
  return [...starts, ...entries, ...finals, ...comments, ...plans];
}
