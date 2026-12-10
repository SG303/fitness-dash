/**
 * Shape of trainingsdaten.json (schema_version 1), first written by Hermes and
 * now by the log service. Only the fields the dashboard reads; the log service
 * keeps every other field of the file untouched.
 */

export interface RawSet {
  set_number?: number;
  side?: string | null;
  reps?: number | null;
  weight_kg?: number | null;
  duration_seconds?: number | null;
}

export interface RawEntry {
  entry_id: string;
  session_id: string | null;
  workout_date: string | null;
  plan: string | null;
  exercise_id: string;
  exercise_name: string | null;
  plan_position: number | null;
  /** "reported_performance", "reported_skip" or "retracted" (a correction that removes the entry). */
  entry_type: string;
  sets: RawSet[];
  /** entry_id of an earlier entry this one replaces; only the correction counts. */
  corrects_entry_id?: string | null;
}

export interface RawSession {
  session_id: string;
  plan: string | null;
  workout_date: string | null;
  /** "completed", "in_progress" or "retracted"; only completed sessions count as workouts. */
  status: string;
  /** Time from the start to the end report, breaks included; null while unknown. */
  duration_seconds?: number | null;
  /** ISO timestamps of start and end, set by the app; Hermes sessions have neither. */
  started_at?: string | null;
  ended_at?: string | null;
  /** Client time of the last change (UTC); missing on Hermes sessions. */
  updated_at?: string;
}

export interface RawComment {
  exercise_id: string;
  text: string | null;
  updated_at: string;
  /** Counts the text changes; the old texts are in the top-level comment_history. */
  revision?: number;
}

/** How an exercise is measured; chosen when it is created and never changed. */
export type Measurement = 'reps_weight' | 'reps' | 'duration';

export interface RawPlanExercise {
  exercise_id: string;
  /** Display name; null keeps the default name (EXERCISE_NAMES or the logged name). */
  name: string | null;
  measurement: Measurement;
  /** Default number of sets. */
  sets: number;
}

export interface RawPlan {
  exercises: RawPlanExercise[];
  /** A removed plan stays in the file but no longer rotates. */
  removed: boolean;
  /** Client time of the last change (UTC); missing on plans derived from the history. */
  updated_at?: string;
}

export interface RawData {
  schema_version: number;
  updated_at: string;
  timezone: string;
  sessions: Record<string, RawSession>;
  performance_entries: RawEntry[];
  exercise_comments: Record<string, RawComment>;
  /** Plans by key ("A" … "Z"), rotating in alphabetical order. Missing until a plan is edited: then they are derived from the history. */
  plans?: Record<string, RawPlan>;
  /** Incremented by the log service on every write; missing counts as 0. */
  revision?: number;
}

/** Shape of gewichtsdaten.json as written by the optional Withings service (schema_version 1). */
export interface RawWeightData {
  schema_version: number;
  /** Time of the last successful sync with Withings. */
  updated_at: string;
  timezone: string;
  /** Oldest first. */
  measurements: RawMeasurement[];
}

export interface RawMeasurement {
  measured_at: string;
  /** Local calendar date, "YYYY-MM-DD". */
  date: string;
  weight_kg: number;
}
