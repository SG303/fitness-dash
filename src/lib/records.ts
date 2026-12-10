/**
 * Records are the changes the app sends to the log service: performance and
 * skip entries (with corrections and retractions), sessions, exercise comments
 * and plans. This module validates them and applies them to the raw
 * trainingsdaten.json. The browser (view and export), the log service and the
 * dev server share it, so all three apply a record the same way.
 *
 * Plain TypeScript with erasable syntax and no runtime imports: Node runs it
 * directly in the log service.
 */
import type { Measurement, RawData, RawEntry, RawPlan, RawPlanExercise, RawSet } from './types';

/** Limits of one POST /api/records request; the client cuts its batches below them. */
export const MAX_BATCH_RECORDS = 100;
export const MAX_BATCH_BYTES = 256 * 1024;
/** Field limits; the client caps its input to them, so no record is too large to send. */
export const MAX_SETS = 20;
export const MAX_NAME = 80;
export const MAX_COMMENT = 1000;
export const MAX_PLAN_EXERCISES = 30;
export const MAX_PLAN_SETS = 10;
/** A longer workout gets no derived duration: the end was most likely forgotten. */
export const MAX_DURATION_SECONDS = 12 * 3600;

export type SessionStatus = 'in_progress' | 'completed' | 'retracted';
export type EntryType = 'reported_performance' | 'reported_skip' | 'retracted';
export const MEASUREMENTS: Measurement[] = ['reps_weight', 'reps', 'duration'];

/** A new performance or skip entry, a correction (corrects_entry_id set) or a retraction (entry_type "retracted"). */
export interface EntryRecord {
  type: 'entry';
  entry_id: string;
  session_id: string;
  workout_date: string;
  plan: string | null;
  exercise_id: string;
  exercise_name: string | null;
  plan_position: number | null;
  entry_type: EntryType;
  sets: RawSet[];
  corrects_entry_id: string | null;
}

/** The whole client-owned state of a session: start, end, retraction and later edits are all this record. */
export interface SessionRecord {
  type: 'session';
  session_id: string;
  plan: string | null;
  workout_date: string;
  started_at: string | null;
  ended_at: string | null;
  status: SessionStatus;
  updated_at: string;
}

/** The note on an exercise; text null clears it. */
export interface CommentRecord {
  type: 'comment';
  exercise_id: string;
  text: string | null;
  updated_at: string;
}

export interface PlanRecord {
  type: 'plan';
  plan: string;
  exercises: RawPlanExercise[];
  removed: boolean;
  updated_at: string;
}

export type LogRecord = EntryRecord | SessionRecord | CommentRecord | PlanRecord;

export type RecordResult = { status: 'accepted' } | { status: 'duplicate' } | { status: 'rejected'; reason: string };

/** A POST /api/records body. */
export interface Batch {
  /** The revision of the client's last confirmed file. */
  base_revision: number;
  /** Set by the recovery after a server restore: skips the revision check. */
  recovery?: boolean;
  records: LogRecord[];
}

// ---------------------------------------------------------------------------
// Identifiers and timestamps

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const SLUG_DENYLIST = new Set(['constructor', 'prototype', 'tostring', 'valueof', 'hasownproperty']);
const PLAN_KEY = /^[A-Z]$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
/** Imported Hermes IDs: any printable text of sane length. */
const LEGACY_ID = /^[\x21-\x7e]{1,120}$/;

export const isUuid = (id: unknown): id is string => typeof id === 'string' && UUID.test(id);
export const isPlanKey = (key: unknown): key is string => typeof key === 'string' && PLAN_KEY.test(key);

/** A new exercise_id: lower-case words joined by single underscores, never a prototype key. */
export function isExerciseId(id: unknown): id is string {
  return typeof id === 'string' && id.length <= 60 && SLUG.test(id) && !SLUG_DENYLIST.has(id);
}

export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

export function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && TIMESTAMP.test(value) && Number.isFinite(Date.parse(value));
}

/** Whether a client timestamp is later than a stored one; a missing or unreadable stored value is older than any. */
export function isNewer(value: string, stored: unknown): boolean {
  const old = typeof stored === 'string' ? Date.parse(stored) : NaN;
  return !Number.isFinite(old) || Date.parse(value) > old;
}

/** A client updated_at that is later than both now and the previous value of the same record (UTC, ms). */
export function nextTimestamp(previous: string | null | undefined, now = Date.now()): string {
  const last = previous ? Date.parse(previous) : NaN;
  return new Date(Number.isFinite(last) ? Math.max(now, last + 1) : now).toISOString();
}

/** Own property lookup: maps from the file are never read through their prototype. */
export function own<T>(map: Record<string, T> | undefined, key: string): T | undefined {
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}

// ---------------------------------------------------------------------------
// Validation

type Check<T> = T | { error: string };
const fail = (error: string) => ({ error });
const isFail = <T>(v: Check<T>): v is { error: string } =>
  typeof v === 'object' && v !== null && 'error' in v && Object.keys(v).length === 1;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: string[]): string | null {
  for (const key of Object.keys(value)) if (!keys.includes(key)) return `unknown field ${key}`;
  for (const key of keys) if (!Object.hasOwn(value, key)) return `missing field ${key}`;
  return null;
}

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isNum = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const isRef = (v: unknown): v is string => typeof v === 'string' && (UUID.test(v) || LEGACY_ID.test(v));

const SET_KEYS = ['set_number', 'side', 'reps', 'weight_kg', 'duration_seconds'];

/** Checks a set and drops its null fields, so equal sets always look the same. */
function checkSet(value: unknown): Check<RawSet> {
  if (!isObject(value)) return fail('set is not an object');
  const set: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (!SET_KEYS.includes(key)) return fail(`unknown set field ${key}`);
    if (v !== null) set[key] = v;
  }
  if (!isInt(set.set_number, 1, 99)) return fail('invalid set_number');
  if (set.side !== undefined && set.side !== 'left' && set.side !== 'right') return fail('invalid side');
  if (set.reps !== undefined && !isInt(set.reps, 0, 1000)) return fail('invalid reps');
  if (set.weight_kg !== undefined && !isNum(set.weight_kg, 0, 1000)) return fail('invalid weight_kg');
  if (set.duration_seconds !== undefined && !isInt(set.duration_seconds, 0, 36000)) return fail('invalid duration_seconds');
  return set as RawSet;
}

function checkEntry(r: Record<string, unknown>): Check<EntryRecord> {
  const keys = exactKeys(r, [
    'type', 'entry_id', 'session_id', 'workout_date', 'plan', 'exercise_id', 'exercise_name',
    'plan_position', 'entry_type', 'sets', 'corrects_entry_id',
  ]);
  if (keys) return fail(keys);
  if (!isUuid(r.entry_id)) return fail('entry_id is not a UUID');
  if (!isRef(r.session_id)) return fail('invalid session_id');
  if (!isDate(r.workout_date)) return fail('invalid workout_date');
  if (r.plan !== null && !isPlanKey(r.plan)) return fail('invalid plan');
  if (!isRef(r.exercise_id)) return fail('invalid exercise_id');
  if (r.exercise_name !== null && !isText(r.exercise_name, MAX_NAME)) return fail('invalid exercise_name');
  if (r.plan_position !== null && !isInt(r.plan_position, 1, 99)) return fail('invalid plan_position');
  if (!['reported_performance', 'reported_skip', 'retracted'].includes(r.entry_type as string)) return fail('invalid entry_type');
  if (r.corrects_entry_id !== null && !isRef(r.corrects_entry_id)) return fail('invalid corrects_entry_id');
  if (r.entry_type === 'retracted' && r.corrects_entry_id === null) return fail('a retraction needs corrects_entry_id');
  if (!Array.isArray(r.sets) || r.sets.length > MAX_SETS) return fail('invalid sets');
  const performance = r.entry_type === 'reported_performance';
  if (performance ? r.sets.length === 0 : r.sets.length > 0) return fail('sets do not match entry_type');
  const sets: RawSet[] = [];
  for (const s of r.sets) {
    const set = checkSet(s);
    if (isFail(set)) return set;
    sets.push(set);
  }
  return { ...(r as unknown as EntryRecord), sets };
}

function checkSession(r: Record<string, unknown>): Check<SessionRecord> {
  const keys = exactKeys(r, ['type', 'session_id', 'plan', 'workout_date', 'started_at', 'ended_at', 'status', 'updated_at']);
  if (keys) return fail(keys);
  if (!isRef(r.session_id)) return fail('invalid session_id');
  if (r.plan !== null && !isPlanKey(r.plan)) return fail('invalid plan');
  if (!isDate(r.workout_date)) return fail('invalid workout_date');
  if (r.started_at !== null && !isTimestamp(r.started_at)) return fail('invalid started_at');
  if (r.ended_at !== null && !isTimestamp(r.ended_at)) return fail('invalid ended_at');
  if (r.started_at && r.ended_at && Date.parse(r.ended_at) < Date.parse(r.started_at)) return fail('ended_at before started_at');
  if (!['in_progress', 'completed', 'retracted'].includes(r.status as string)) return fail('invalid status');
  if (!isTimestamp(r.updated_at)) return fail('invalid updated_at');
  return r as unknown as SessionRecord;
}

function checkComment(r: Record<string, unknown>): Check<CommentRecord> {
  const keys = exactKeys(r, ['type', 'exercise_id', 'text', 'updated_at']);
  if (keys) return fail(keys);
  if (!isRef(r.exercise_id)) return fail('invalid exercise_id');
  if (r.text !== null && !isText(r.text, MAX_COMMENT)) return fail('invalid text');
  if (!isTimestamp(r.updated_at)) return fail('invalid updated_at');
  return r as unknown as CommentRecord;
}

function checkPlanExercise(value: unknown): Check<RawPlanExercise> {
  if (!isObject(value)) return fail('plan exercise is not an object');
  const keys = exactKeys(value, ['exercise_id', 'name', 'measurement', 'sets']);
  if (keys) return fail(keys);
  // Exercises from Hermes keep their IDs; new ones are slugs (checked when they first appear).
  if (!isRef(value.exercise_id)) return fail('invalid exercise_id');
  if (value.name !== null && !isText(value.name, MAX_NAME)) return fail('invalid name');
  if (!MEASUREMENTS.includes(value.measurement as Measurement)) return fail('invalid measurement');
  if (!isInt(value.sets, 1, MAX_PLAN_SETS)) return fail('invalid sets');
  return value as unknown as RawPlanExercise;
}

function checkPlan(r: Record<string, unknown>): Check<PlanRecord> {
  const keys = exactKeys(r, ['type', 'plan', 'exercises', 'removed', 'updated_at']);
  if (keys) return fail(keys);
  if (!isPlanKey(r.plan)) return fail('invalid plan');
  if (typeof r.removed !== 'boolean') return fail('invalid removed');
  if (!isTimestamp(r.updated_at)) return fail('invalid updated_at');
  if (!Array.isArray(r.exercises) || r.exercises.length > MAX_PLAN_EXERCISES) return fail('invalid exercises');
  const seen = new Set<string>();
  for (const e of r.exercises) {
    const exercise = checkPlanExercise(e);
    if (isFail(exercise)) return exercise;
    if (seen.has(exercise.exercise_id)) return fail('exercise listed twice');
    seen.add(exercise.exercise_id);
  }
  return r as unknown as PlanRecord;
}

/** The record if it is well-formed, else the reason it is not. */
export function checkRecord(value: unknown): Check<LogRecord> {
  if (!isObject(value)) return fail('record is not an object');
  switch (value.type) {
    case 'entry':
      return checkEntry(value);
    case 'session':
      return checkSession(value);
    case 'comment':
      return checkComment(value);
    case 'plan':
      return checkPlan(value);
    default:
      return fail('unknown record type');
  }
}

/** Checks a request body; the records themselves are checked one by one when applied. */
export function checkBatch(value: unknown): Check<{ base_revision: number; recovery: boolean; records: unknown[] }> {
  if (!isObject(value)) return fail('body is not an object');
  for (const key of Object.keys(value)) {
    if (!['base_revision', 'recovery', 'records'].includes(key)) return fail(`unknown field ${key}`);
  }
  if (!isInt(value.base_revision, 0, Number.MAX_SAFE_INTEGER)) return fail('invalid base_revision');
  if (value.recovery !== undefined && typeof value.recovery !== 'boolean') return fail('invalid recovery');
  if (!Array.isArray(value.records) || value.records.length === 0 || value.records.length > MAX_BATCH_RECORDS) {
    return fail('invalid records');
  }
  return { base_revision: value.base_revision, recovery: value.recovery === true, records: value.records };
}

/** Why a file cannot be written to, or null if it can. */
export function checkFile(value: unknown): string | null {
  if (!isObject(value)) return 'not a JSON object';
  if (value.schema_version !== 1) return `unknown schema_version ${String(value.schema_version)}`;
  if (!isObject(value.sessions)) return 'sessions missing';
  if (!Array.isArray(value.performance_entries)) return 'performance_entries missing';
  // The rules read these fields; anything else in the file is kept as it is.
  for (const [id, s] of Object.entries(value.sessions)) {
    if (!isObject(s)) return `session ${id} is not an object`;
  }
  for (const e of value.performance_entries) {
    if (!isObject(e) || typeof e.entry_id !== 'string' || typeof e.exercise_id !== 'string') return 'invalid performance entry';
    if (e.corrects_entry_id != null && typeof e.corrects_entry_id !== 'string') return 'invalid corrects_entry_id';
    if (!Array.isArray(e.sets) || !e.sets.every(isObject)) return `invalid sets in entry ${e.entry_id}`;
  }
  for (const c of Object.values(isObject(value.exercise_comments) ? value.exercise_comments : {})) {
    if (!isObject(c)) return 'invalid exercise comment';
  }
  for (const p of Object.values(isObject(value.plans) ? value.plans : {})) {
    if (!isObject(p) || !Array.isArray(p.exercises) || !p.exercises.every(isObject)) return 'invalid plan';
  }
  if (value.exercise_comments !== undefined && !isObject(value.exercise_comments)) return 'exercise_comments is not an object';
  if (value.plans !== undefined && !isObject(value.plans)) return 'plans is not an object';
  if (value.revision !== undefined && !isInt(value.revision, 0, Number.MAX_SAFE_INTEGER)) return 'invalid revision';
  return null;
}

export function revisionOf(file: unknown): number {
  return isObject(file) && isInt(file.revision, 0, Number.MAX_SAFE_INTEGER) ? file.revision : 0;
}

// ---------------------------------------------------------------------------
// Reading the history

/**
 * Entries that count: the last entry of every correction chain, without
 * retractions and without entries of sessions that are in progress or retracted.
 */
export function currentEntries(data: Pick<RawData, 'sessions' | 'performance_entries'>): RawEntry[] {
  const corrected = new Set(data.performance_entries.map((e) => e.corrects_entry_id).filter(Boolean));
  return data.performance_entries.filter((e) => {
    if (corrected.has(e.entry_id) || e.entry_type === 'retracted') return false;
    const status = e.session_id ? own(data.sessions, e.session_id)?.status : undefined;
    return status !== 'in_progress' && status !== 'retracted';
  });
}

/** How an exercise was measured so far: weight beats time beats reps. */
export function measurementOf(sets: RawSet[]): Measurement {
  if (sets.some((s) => s.weight_kg)) return 'reps_weight';
  if (sets.some((s) => s.duration_seconds)) return 'duration';
  return 'reps';
}

/** Sets of an entry; sets reported per side count once ("2 × 12 pro Seite" is two sets). */
export function setCount(sets: RawSet[]): number {
  const perSide = new Map<string, number>();
  for (const s of sets) perSide.set(s.side ?? '', (perSide.get(s.side ?? '') ?? 0) + 1);
  return Math.max(0, ...perSide.values());
}

/**
 * Plans as the history shows them, for files without `plans`: per plan key the
 * exercises of its latest workout in plan order, with the set count of their
 * last performance.
 */
export function derivePlans(data: Pick<RawData, 'sessions' | 'performance_entries'>): Record<string, RawPlan> {
  const entries = currentEntries(data).filter(
    (e) => e.entry_type === 'reported_performance' || e.entry_type === 'reported_skip',
  );
  const latest = new Map<string, { date: string; id: string }>();
  const workoutOf = (e: RawEntry) => {
    const session = e.session_id ? own(data.sessions, e.session_id) : undefined;
    const date = session?.workout_date ?? e.workout_date;
    const plan = session?.plan ?? e.plan;
    return date && isPlanKey(plan) ? { date, plan, id: e.session_id ?? `${date}-${plan}` } : null;
  };
  for (const e of entries) {
    const w = workoutOf(e);
    if (!w) continue;
    const best = latest.get(w.plan);
    if (!best || w.date > best.date || (w.date === best.date && w.id > best.id)) latest.set(w.plan, w);
  }
  const plans: Record<string, RawPlan> = {};
  for (const [plan, { id }] of [...latest].sort(([a], [b]) => a.localeCompare(b))) {
    const inWorkout = entries
      .filter((e) => workoutOf(e)?.id === id)
      .sort((a, b) => (a.plan_position ?? 99) - (b.plan_position ?? 99));
    const exercises: RawPlanExercise[] = [];
    for (const e of inWorkout) {
      if (exercises.some((x) => x.exercise_id === e.exercise_id)) continue;
      const done = entries.filter((x) => x.exercise_id === e.exercise_id && x.entry_type === 'reported_performance');
      const last = done[done.length - 1];
      exercises.push({
        exercise_id: e.exercise_id,
        name: null,
        measurement: measurementOf(done.flatMap((x) => x.sets)),
        sets: last ? Math.min(MAX_PLAN_SETS, Math.max(1, setCount(last.sets))) : 3,
      });
    }
    plans[plan] = { exercises, removed: false };
  }
  return plans;
}

/** The plans of the file, or the derived ones while the file has none. */
export function plansOf(data: Pick<RawData, 'sessions' | 'performance_entries' | 'plans'>): Record<string, RawPlan> {
  return data.plans ?? derivePlans(data);
}

// ---------------------------------------------------------------------------
// Applying records

/** JSON with sorted keys, so equal content compares equal. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v,
  );
}

/** Compares only the fields the client sends; fields the server adds or Hermes wrote are ignored. */
function sameFields(record: Record<string, unknown>, stored: Record<string, unknown>): boolean {
  return Object.keys(record).every((k) => k === 'type' || canonical(record[k]) === canonical(stored[k] ?? null));
}

const accepted: RecordResult = { status: 'accepted' };
const duplicate: RecordResult = { status: 'duplicate' };
const rejected = (reason: string): RecordResult => ({ status: 'rejected', reason });

type File = RawData & Record<string, unknown>;

function applyEntry(file: File, r: EntryRecord, byId: Map<string, RawEntry>): RecordResult {
  const existing = byId.get(r.entry_id);
  if (existing) return sameFields({ ...r }, { ...existing }) ? duplicate : rejected('entry_id already used');
  const session = own(file.sessions, r.session_id);
  if (!session) return rejected('unknown session');
  if (r.corrects_entry_id !== null) {
    const target = byId.get(r.corrects_entry_id);
    if (!target) return rejected('corrected entry not found');
    if (target.session_id !== r.session_id || target.exercise_id !== r.exercise_id) {
      return rejected('correction must keep session and exercise');
    }
    if (file.performance_entries.some((e) => e.corrects_entry_id === target.entry_id)) {
      return rejected('corrected entry is not the end of its chain');
    }
  } else {
    if (session.status === 'retracted') return rejected('session retracted');
    if (!isExerciseId(r.exercise_id) && !file.performance_entries.some((e) => e.exercise_id === r.exercise_id)) {
      return rejected('invalid exercise_id');
    }
  }
  const { type: _type, ...entry } = r;
  void _type;
  file.performance_entries.push(entry);
  byId.set(entry.entry_id, entry);
  return accepted;
}

function applySession(file: File, r: SessionRecord): RecordResult {
  const existing = own(file.sessions, r.session_id);
  const { type: _type, ...fields } = r;
  void _type;
  if (existing) {
    if (sameFields(fields, { ...existing })) return duplicate;
    if (!isNewer(r.updated_at, existing.updated_at)) return rejected('stale');
  } else if (!isUuid(r.session_id)) {
    return rejected('session_id is not a UUID');
  }
  const session = { ...existing, ...fields };
  if (r.started_at && r.ended_at) {
    const seconds = Math.round((Date.parse(r.ended_at) - Date.parse(r.started_at)) / 1000);
    if (seconds > 0 && seconds <= MAX_DURATION_SECONDS) session.duration_seconds = seconds;
  }
  file.sessions[r.session_id] = session;
  return accepted;
}

function applyComment(file: File, r: CommentRecord): RecordResult {
  file.exercise_comments ??= {};
  const existing = own(file.exercise_comments, r.exercise_id);
  if (existing) {
    if (existing.text === r.text && existing.updated_at === r.updated_at) return duplicate;
    if (!isNewer(r.updated_at, existing.updated_at)) return rejected('stale');
    if (existing.text !== r.text) {
      // As Hermes did: the old text goes to the history and the revision counts up.
      const revision = typeof existing.revision === 'number' ? existing.revision : 1;
      if (!Array.isArray(file.comment_history)) file.comment_history = [];
      (file.comment_history as unknown[]).push({
        exercise_id: r.exercise_id,
        text: existing.text,
        revision,
        updated_at: existing.updated_at,
      });
      existing.revision = revision + 1;
    }
    existing.text = r.text;
    existing.updated_at = r.updated_at;
  } else {
    if (!isExerciseId(r.exercise_id) && !file.performance_entries.some((e) => e.exercise_id === r.exercise_id)) {
      return rejected('invalid exercise_id');
    }
    file.exercise_comments[r.exercise_id] = { exercise_id: r.exercise_id, text: r.text, revision: 1, updated_at: r.updated_at };
  }
  return accepted;
}

function applyPlan(file: File, r: PlanRecord): RecordResult {
  // The first edited plan turns the derived plans into stored ones, so the others stay as they were.
  const plans = file.plans ?? derivePlans(file);
  const existing = own(plans, r.plan);
  const fields = { exercises: r.exercises, removed: r.removed, updated_at: r.updated_at };
  if (existing) {
    if (sameFields(fields, { ...existing })) return duplicate;
    if (!isNewer(r.updated_at, existing.updated_at)) return rejected('stale');
  }
  const logged = new Set(file.performance_entries.map((e) => e.exercise_id));
  for (const exercise of r.exercises) {
    if (!logged.has(exercise.exercise_id) && !isExerciseId(exercise.exercise_id)) return rejected('invalid exercise_id');
    // Only plans the app saved fix a measurement; derived ones (no updated_at) guess it from the history.
    const before = Object.values(file.plans ?? {})
      .filter((p) => p.updated_at)
      .flatMap((p) => p.exercises)
      .find((x) => x.exercise_id === exercise.exercise_id);
    if (before && before.measurement !== exercise.measurement) return rejected('measurement of an exercise cannot change');
  }
  plans[r.plan] = { ...existing, ...fields };
  file.plans = plans;
  return accepted;
}

/**
 * Applies records in order to a copy of the raw file. A record may refer to
 * an earlier one of the same list. Every field the records do not own stays
 * as it was.
 */
export function applyRecords<T extends object>(raw: T, records: unknown[]): { file: T; results: RecordResult[]; changed: boolean } {
  const file = structuredClone(raw) as unknown as File;
  file.sessions ??= {};
  file.performance_entries ??= [];
  const byId = new Map(file.performance_entries.map((e) => [e.entry_id, e]));
  const results = records.map((value): RecordResult => {
    const record = checkRecord(value);
    if (isFail(record)) return rejected(record.error);
    switch (record.type) {
      case 'entry':
        return applyEntry(file, record, byId);
      case 'session':
        return applySession(file, record);
      case 'comment':
        return applyComment(file, record);
      case 'plan':
        return applyPlan(file, record);
    }
  });
  return { file: file as unknown as T, results, changed: results.some((r) => r.status === 'accepted') };
}
