/**
 * Logging a workout: the draft of the active workout and the records that
 * starting, finishing, skipping, correcting and ending produce, plus plan
 * edits, export and import. Pure functions; the device store and the sync
 * live in device.svelte.ts.
 */
import { todayIn } from './dates';
import { describeSets } from './model';
import {
  MAX_COMMENT,
  MAX_NAME,
  MAX_PLAN_SETS,
  MAX_SETS,
  applyRecords,
  currentEntries,
  isExerciseId,
  measurementOf,
  nextTimestamp,
  own,
  plansOf,
  type CommentRecord,
  type EntryRecord,
  type LogRecord,
  type PlanRecord,
  type SessionRecord,
} from './records';
import type { Measurement, RawData, RawEntry, RawPlan, RawPlanExercise, RawSession, RawSet } from './types';

/** An open workout older than this asks on the next open whether to end it. */
export const STALE_WORKOUT_HOURS = 4;
/** Prefilled values for an exercise without history. */
const DEFAULT_REPS = 10;
const DEFAULT_SECONDS = 30;

export const MEASUREMENT_NAMES: Record<Measurement, string> = {
  reps_weight: 'Wiederholungen und Gewicht',
  reps: 'Nur Wiederholungen',
  duration: 'Dauer',
};

export interface DraftSet {
  set_number: number;
  side?: 'left' | 'right';
  reps: number | null;
  weight_kg: number | null;
  duration_seconds: number | null;
}

export interface DraftExercise {
  exercise_id: string;
  name: string;
  measurement: Measurement;
  plan_position: number;
  /** Added for this workout only; never part of the plan. */
  extra: boolean;
  status: 'open' | 'done' | 'skipped';
  sets: DraftSet[];
  /** The last entry sent for this exercise; a later change corrects it. */
  entry_id: string | null;
  done_at: string | null;
}

export interface Draft {
  /** The session record last sent for this workout. */
  session: SessionRecord;
  exercises: DraftExercise[];
}

export type Uuid = () => string;

/** crypto.randomUUID needs a secure context; plain-HTTP test instances fall back to getRandomValues. */
export const uuid: Uuid = () => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

function planOf(data: RawData, e: RawEntry): string | null {
  return (e.session_id ? own(data.sessions, e.session_id)?.plan : null) ?? e.plan;
}

function toDraftSets(sets: RawSet[]): DraftSet[] {
  return sets.slice(0, MAX_SETS).map((s, i) => ({
    set_number: i + 1,
    ...(s.side === 'left' || s.side === 'right' ? { side: s.side } : {}),
    reps: s.reps ?? null,
    weight_kg: s.weight_kg ?? null,
    duration_seconds: s.duration_seconds ?? null,
  }));
}

export function defaultSets(measurement: Measurement, count: number): DraftSet[] {
  return Array.from({ length: count }, (_, i) => ({
    set_number: i + 1,
    reps: measurement === 'duration' ? null : DEFAULT_REPS,
    weight_kg: null,
    duration_seconds: measurement === 'duration' ? DEFAULT_SECONDS : null,
  }));
}

/** The values from last time: the last performance in this plan, else the last one anywhere, else defaults. */
export function prefill(data: RawData, plan: string | null, exercise: RawPlanExercise): DraftSet[] {
  const done = currentEntries(data).filter(
    (e) => e.exercise_id === exercise.exercise_id && e.entry_type === 'reported_performance' && e.sets.length > 0,
  );
  const last = done.findLast((e) => planOf(data, e) === plan) ?? done[done.length - 1];
  return last ? toDraftSets(last.sets) : defaultSets(exercise.measurement, exercise.sets);
}

/** All exercises known from the plans and the history, with their fixed measurement. */
export function knownExercises(data: RawData, names: Map<string, string>): RawPlanExercise[] {
  const known = new Map<string, RawPlanExercise>();
  for (const plan of Object.values(plansOf(data))) {
    for (const e of plan.exercises) if (!known.has(e.exercise_id)) known.set(e.exercise_id, { ...e, name: names.get(e.exercise_id) ?? e.name });
  }
  const entries = currentEntries(data).filter((e) => e.entry_type === 'reported_performance');
  for (const e of entries) {
    if (known.has(e.exercise_id)) continue;
    const sets = entries.filter((x) => x.exercise_id === e.exercise_id).flatMap((x) => x.sets);
    known.set(e.exercise_id, {
      exercise_id: e.exercise_id,
      name: names.get(e.exercise_id) ?? e.exercise_name,
      measurement: measurementOf(sets),
      sets: 3,
    });
  }
  return [...known.values()];
}

function draftExercise(data: RawData, plan: string | null, e: RawPlanExercise, name: string, position: number, extra: boolean): DraftExercise {
  return {
    exercise_id: e.exercise_id,
    name,
    measurement: e.measurement,
    plan_position: position,
    extra,
    status: 'open',
    sets: prefill(data, plan, e),
    entry_id: null,
    done_at: null,
  };
}

/** Starts the next plan: the draft with prefilled values and the session record to send. */
export function startWorkout(
  data: RawData,
  plan: string,
  nameOf: (id: string) => string,
  now: Date,
  id: Uuid = uuid,
): { draft: Draft; record: SessionRecord } {
  const stamp = now.toISOString();
  const record: SessionRecord = {
    type: 'session',
    session_id: id(),
    plan,
    workout_date: todayIn(data.timezone, now),
    started_at: stamp,
    ended_at: null,
    status: 'in_progress',
    updated_at: stamp,
  };
  const exercises = (own(plansOf(data), plan)?.exercises ?? []).map((e, i) =>
    draftExercise(data, plan, e, nameOf(e.exercise_id), i + 1, false),
  );
  return { draft: { session: record, exercises }, record };
}

/** Adds an exercise for this workout only; the plan stays as it is. */
export function addExtra(draft: Draft, data: RawData, exercise: RawPlanExercise, name: string): Draft {
  const position = Math.max(0, ...draft.exercises.map((e) => e.plan_position)) + 1;
  return { ...draft, exercises: [...draft.exercises, draftExercise(data, draft.session.plan, exercise, name, position, true)] };
}

function cleanSets(sets: DraftSet[], measurement: Measurement): RawSet[] {
  return sets.map((s, i) => {
    const set: RawSet = { set_number: i + 1 };
    if (s.side) set.side = s.side;
    if (measurement === 'duration') {
      if (s.duration_seconds !== null) set.duration_seconds = s.duration_seconds;
    } else {
      if (s.reps !== null) set.reps = s.reps;
      if (measurement === 'reps_weight' && s.weight_kg !== null) set.weight_kg = s.weight_kg;
    }
    return set;
  });
}

/** Whether every set has the values its measurement needs. */
export function setsComplete(sets: DraftSet[], measurement: Measurement): boolean {
  if (sets.length === 0 || sets.length > MAX_SETS) return false;
  const ok = (v: number | null, max: number) => v !== null && Number.isFinite(v) && v >= 0 && v <= max;
  return sets.every((s) =>
    measurement === 'duration'
      ? ok(s.duration_seconds, 36000) && Number.isInteger(s.duration_seconds)
      : ok(s.reps, 1000) && Number.isInteger(s.reps) && (measurement === 'reps' || ok(s.weight_kg, 1000)),
  );
}

function entryRecord(draft: Draft, ex: DraftExercise, entryType: 'reported_performance' | 'reported_skip', id: Uuid): EntryRecord {
  return {
    type: 'entry',
    entry_id: id(),
    session_id: draft.session.session_id,
    workout_date: draft.session.workout_date,
    plan: draft.session.plan,
    exercise_id: ex.exercise_id,
    exercise_name: ex.name.slice(0, MAX_NAME),
    plan_position: ex.plan_position,
    entry_type: entryType,
    sets: entryType === 'reported_performance' ? cleanSets(ex.sets, ex.measurement) : [],
    // A second report for the same exercise corrects the first.
    corrects_entry_id: ex.entry_id,
  };
}

/** "Erledigt" (or "Auslassen") for one exercise: the updated draft and the entry to send. */
export function finishExercise(
  draft: Draft,
  index: number,
  outcome: 'done' | 'skipped',
  now: Date,
  id: Uuid = uuid,
): { draft: Draft; record: EntryRecord } {
  const ex = draft.exercises[index];
  const record = entryRecord(draft, ex, outcome === 'done' ? 'reported_performance' : 'reported_skip', id);
  const exercises = draft.exercises.map((e, i) =>
    i === index ? { ...e, status: outcome, entry_id: record.entry_id, done_at: now.toISOString() } : e,
  );
  return { draft: { ...draft, exercises }, record };
}

function sessionUpdate(session: SessionRecord, changes: Partial<SessionRecord>, now: Date): SessionRecord {
  return { ...session, ...changes, updated_at: nextTimestamp(session.updated_at, now.getTime()) };
}

/** "Training beenden": the session record with its end. */
export function endWorkout(draft: Draft, endedAt: Date, now: Date): SessionRecord {
  const started = draft.session.started_at ? Date.parse(draft.session.started_at) : -Infinity;
  const end = new Date(Math.max(endedAt.getTime(), started)).toISOString();
  return sessionUpdate(draft.session, { ended_at: end, status: 'completed' }, now);
}

/** A workout started by mistake: retracted, never deleted. */
export function discardWorkout(draft: Draft, now: Date): SessionRecord {
  return sessionUpdate(draft.session, { status: 'retracted' }, now);
}

/** An open workout older than STALE_WORKOUT_HOURS asks whether to end it. */
export function isStale(draft: Draft, now: Date): boolean {
  const started = Date.parse(draft.session.started_at ?? draft.session.updated_at);
  return now.getTime() - started > STALE_WORKOUT_HOURS * 3600_000;
}

/** Proposed end of a forgotten workout: the time of the last finished exercise, else the start. */
export function proposedEnd(draft: Draft): Date {
  const times = draft.exercises.map((e) => e.done_at).filter((t): t is string => t !== null).map(Date.parse);
  return new Date(Math.max(Date.parse(draft.session.started_at ?? draft.session.updated_at), ...times));
}

// ---------------------------------------------------------------------------
// Past workouts

/** The session record for an edit of a stored session (times or retraction). */
export function editSession(session: RawSession, changes: Partial<SessionRecord>, now: Date): SessionRecord {
  const status = session.status === 'in_progress' || session.status === 'retracted' ? session.status : 'completed';
  const base: SessionRecord = {
    type: 'session',
    session_id: session.session_id,
    plan: session.plan,
    workout_date: session.workout_date ?? '',
    started_at: session.started_at ?? null,
    ended_at: session.ended_at ?? null,
    status,
    updated_at: session.updated_at ?? new Date(0).toISOString(),
  };
  return sessionUpdate(base, changes, now);
}

/** A correction of a stored entry with new sets. */
export function correctEntry(entry: RawEntry, data: RawData, sets: DraftSet[], measurement: Measurement, id: Uuid = uuid): EntryRecord {
  const session = entry.session_id ? own(data.sessions, entry.session_id) : undefined;
  return {
    type: 'entry',
    entry_id: id(),
    session_id: entry.session_id ?? '',
    workout_date: session?.workout_date ?? entry.workout_date ?? '',
    plan: session?.plan ?? entry.plan,
    exercise_id: entry.exercise_id,
    exercise_name: entry.exercise_name ? entry.exercise_name.slice(0, MAX_NAME) : null,
    plan_position: entry.plan_position,
    entry_type: 'reported_performance',
    sets: cleanSets(sets, measurement),
    corrects_entry_id: entry.entry_id,
  };
}

export function draftSetsOf(entry: RawEntry): DraftSet[] {
  return toDraftSets(entry.sets);
}

export function commentRecord(exerciseId: string, text: string, previous: string | null | undefined, now: Date): CommentRecord {
  const trimmed = text.trim().slice(0, MAX_COMMENT);
  return { type: 'comment', exercise_id: exerciseId, text: trimmed || null, updated_at: nextTimestamp(previous, now.getTime()) };
}

// ---------------------------------------------------------------------------
// Plans

export function planRecord(key: string, exercises: RawPlanExercise[], removed: boolean, previous: string | undefined, now: Date): PlanRecord {
  return {
    type: 'plan',
    plan: key,
    exercises: exercises.map((e) => ({ ...e, name: e.name ? e.name.trim().slice(0, MAX_NAME) || null : null, sets: Math.min(MAX_PLAN_SETS, Math.max(1, e.sets)) })),
    removed,
    updated_at: nextTimestamp(previous, now.getTime()),
  };
}

/**
 * While the file has no stored plans, the derived ones follow the history (a
 * workout's extra exercise would join its plan). Before the first workout or
 * plan edit, these records store them as they are, with a time, so they stay
 * fixed and a recovery can send them again.
 */
export function storeDerivedPlans(data: RawData, plans: Record<string, RawPlan>, now: Date): PlanRecord[] {
  if (data.plans) return [];
  return Object.entries(plans).map(([key, p]) => planRecord(key, p.exercises, p.removed, undefined, now));
}

/** A readable, unique exercise_id from a name: "Bankdrücken eng" → "bankdruecken_eng". */
export function slugFor(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 50)
      .replace(/_+$/, '') || 'uebung';
  let slug = isExerciseId(base) ? base : `uebung_${base}`.replace(/_+/g, '_');
  if (!isExerciseId(slug)) slug = 'uebung';
  for (let n = 2; taken.has(slug); n += 1) slug = `${base}_${n}`;
  return slug;
}

/** The next free plan key after the existing ones (also removed ones, whose history stays). */
export function nextPlanKey(keys: string[]): string | null {
  for (let c = 65; c <= 90; c += 1) {
    const key = String.fromCharCode(c);
    if (!keys.includes(key)) return key;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Export and import

export interface RejectedItem {
  record: LogRecord;
  reason: string;
}

export interface DeviceBackup {
  exported_at: string;
  rejected: RejectedItem[];
  draft: Draft | null;
}

/**
 * A valid trainingsdaten.json: the raw confirmed file with the unsent records
 * applied by the shared rules. Rejected records, unsent records that fail to
 * apply and the open workout go into `device_backup`, which the model and the
 * server ignore, so restoring the file never counts anything twice.
 */
export function buildExport(
  confirmed: object,
  outbox: LogRecord[],
  rejected: RejectedItem[],
  draft: Draft | null,
  now: Date,
): object {
  const { file, results } = applyRecords(confirmed, outbox);
  const failed = outbox.flatMap((record, i) => {
    const r = results[i];
    return r.status === 'rejected' ? [{ record, reason: r.reason }] : [];
  });
  const backup: DeviceBackup = { exported_at: now.toISOString(), rejected: [...rejected, ...failed], draft };
  return { ...file, device_backup: backup };
}

/** Reads the device_backup of an exported file. */
export function readBackup(json: unknown): DeviceBackup | null {
  if (typeof json !== 'object' || json === null) return null;
  const backup = (json as { device_backup?: unknown }).device_backup;
  if (typeof backup !== 'object' || backup === null) return null;
  const b = backup as Partial<DeviceBackup>;
  const rejected = Array.isArray(b.rejected)
    ? b.rejected.filter((r): r is RejectedItem => typeof r === 'object' && r !== null && typeof r.record === 'object' && r.record !== null)
    : [];
  const draft =
    typeof b.draft === 'object' && b.draft !== null && Array.isArray(b.draft.exercises) && typeof b.draft.session === 'object'
      ? b.draft
      : null;
  return { exported_at: typeof b.exported_at === 'string' ? b.exported_at : '', rejected, draft };
}

const kg = new Intl.NumberFormat('de-CH', { maximumFractionDigits: 2 });

/** "3 × 12 × 20 kg", "12, 12, 10 × 45 kg", "2 × 12 pro Seite × 17 kg", "3 × 30 s". */
export function summary(sets: DraftSet[], measurement: Measurement): string {
  const raw = cleanSets(sets, measurement);
  const base = describeSets(raw) || '–';
  if (measurement !== 'reps_weight') return base;
  const weights = [...new Set(sets.map((s) => (s.weight_kg === null ? '?' : kg.format(s.weight_kg))))];
  return `${base} × ${weights.join('/')} kg`;
}
