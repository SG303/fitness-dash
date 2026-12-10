import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { timeIn, zonedIso } from './dates';
import { applyRecords, plansOf, type LogRecord } from './records';
import { canReplace, containsAll, firstBatch, looksRestored, recoveryRecords } from './sync';
import {
  addExtra,
  buildExport,
  correctEntry,
  discardWorkout,
  endWorkout,
  finishExercise,
  isStale,
  nextPlanKey,
  prefill,
  proposedEnd,
  readBackup,
  setsComplete,
  slugFor,
  startWorkout,
  storeDerivedPlans,
} from './training';
import type { RawData } from './types';

const sample = (): RawData => JSON.parse(readFileSync('sample-data/trainingsdaten.json', 'utf8'));
let n = 0;
const id = () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, '0')}`;
const at = (iso: string) => new Date(iso);
const names = (x: string) => x;

/** Applies records like the server does and checks that all are accepted. */
function apply(data: RawData, records: LogRecord[]): RawData {
  const { file, results } = applyRecords(data, records);
  expect(results.map((r) => ('reason' in r ? r.reason : r.status))).toEqual(records.map(() => 'accepted'));
  return file;
}

describe('logging a workout', () => {
  it('starts the plan with last values, logs done and skipped exercises and ends it', () => {
    let data = sample();
    const { draft, record } = startWorkout(data, 'A', names, at('2026-12-01T16:00:00.000Z'), id);
    expect(record).toMatchObject({ plan: 'A', status: 'in_progress', workout_date: '2026-12-01', ended_at: null });
    // Prefilled with the last workout of plan A.
    const press = draft.exercises.find((e) => e.exercise_id === 'incline_chest_press')!;
    expect(press.sets.length).toBeGreaterThan(0);
    expect(press.sets[0].weight_kg).toBeGreaterThan(0);
    data = apply(data, [record]);

    const first = finishExercise(draft, 0, 'done', at('2026-12-01T16:10:00.000Z'), id);
    const second = finishExercise(first.draft, 1, 'skipped', at('2026-12-01T16:20:00.000Z'), id);
    expect(second.record).toMatchObject({ entry_type: 'reported_skip', sets: [] });
    // Changing a finished exercise corrects its entry.
    const changed = { ...second.draft, exercises: second.draft.exercises.map((e, i) => (i === 0 ? { ...e, sets: e.sets.slice(0, 1) } : e)) };
    const corrected = finishExercise(changed, 0, 'done', at('2026-12-01T16:30:00.000Z'), id);
    expect(corrected.record.corrects_entry_id).toBe(first.record.entry_id);
    const end = endWorkout(corrected.draft, at('2026-12-01T17:00:00.000Z'), at('2026-12-01T17:00:00.000Z'));
    data = apply(data, [first.record, second.record, corrected.record, end]);
    expect(data.sessions[record.session_id]).toMatchObject({ status: 'completed', duration_seconds: 3600 });
  });

  it('stores the derived plans with a time before the first workout', () => {
    const data = sample();
    const records = storeDerivedPlans(data, plansOf(data), at('2026-12-01T16:00:00.000Z'));
    expect(records.map((r) => r.plan)).toEqual(['A', 'B']);
    const stored = apply(data, records);
    expect(Object.values(stored.plans ?? {}).every((p) => p.updated_at)).toBe(true);
    expect(storeDerivedPlans(stored, plansOf(stored), at('2026-12-01T16:00:00.000Z'))).toEqual([]);
  });

  it('adds an extra exercise without touching the plan', () => {
    const data = sample();
    const { draft } = startWorkout(data, 'B', names, at('2026-12-01T16:00:00.000Z'), id);
    const extra = addExtra(draft, data, { exercise_id: 'leg_press', name: 'Beinpresse', measurement: 'reps_weight', sets: 3 }, 'Beinpresse');
    expect(extra.exercises.at(-1)).toMatchObject({ exercise_id: 'leg_press', extra: true, plan_position: draft.exercises.length + 1 });
    expect(data.plans).toBeUndefined();
  });

  it('prefills new exercises with defaults and needs complete values', () => {
    const sets = prefill(sample(), 'A', { exercise_id: 'new_move', name: 'Neu', measurement: 'reps_weight', sets: 2 });
    expect(sets).toEqual([
      { set_number: 1, reps: 10, weight_kg: null, duration_seconds: null },
      { set_number: 2, reps: 10, weight_kg: null, duration_seconds: null },
    ]);
    expect(setsComplete(sets, 'reps_weight')).toBe(false);
    expect(setsComplete(sets, 'reps')).toBe(true);
    expect(setsComplete([{ set_number: 1, reps: null, weight_kg: null, duration_seconds: 30 }], 'duration')).toBe(true);
  });

  it('asks to end a workout older than four hours, proposing the last exercise time', () => {
    const { draft } = startWorkout(sample(), 'A', names, at('2026-12-01T16:00:00.000Z'), id);
    const done = finishExercise(draft, 0, 'done', at('2026-12-01T16:40:00.000Z'), id).draft;
    expect(isStale(done, at('2026-12-01T19:59:00.000Z'))).toBe(false);
    expect(isStale(done, at('2026-12-01T20:01:00.000Z'))).toBe(true);
    expect(proposedEnd(done).toISOString()).toBe('2026-12-01T16:40:00.000Z');
  });

  it('retracts a workout started by mistake', () => {
    let data = sample();
    const { draft, record } = startWorkout(data, 'A', names, at('2026-12-01T16:00:00.000Z'), id);
    data = apply(data, [record, discardWorkout(draft, at('2026-12-01T16:00:00.000Z'))]);
    expect(data.sessions[record.session_id].status).toBe('retracted');
  });

  it('corrects a Hermes entry of a past workout', () => {
    let data = sample();
    const old = data.performance_entries[0];
    const record = correctEntry(old, data, [{ set_number: 1, reps: 8, weight_kg: 22, duration_seconds: null }], 'reps_weight', id);
    data = apply(data, [record]);
    expect(data.performance_entries.at(-1)).toMatchObject({ corrects_entry_id: old.entry_id, sets: [{ set_number: 1, reps: 8, weight_kg: 22 }] });
  });

  it('makes readable unique exercise IDs and plan keys', () => {
    expect(slugFor('Bankdrücken eng', new Set())).toBe('bankdruecken_eng');
    expect(slugFor('Beinpresse', new Set(['beinpresse']))).toBe('beinpresse_2');
    expect(slugFor('   ', new Set())).toBe('uebung');
    expect(slugFor('Constructor', new Set())).toBe('uebung_constructor');
    expect(nextPlanKey(['A', 'B', 'D'])).toBe('C');
  });
});

describe('export and import', () => {
  it('exports a valid file with the outbox applied and the rest in device_backup', () => {
    const data = sample();
    const { draft, record } = startWorkout(data, 'A', names, at('2026-12-01T16:00:00.000Z'), id);
    const bad: LogRecord = { ...record, session_id: 'not-a-uuid' };
    const out = buildExport(data, [record, bad], [{ record: bad, reason: 'stale' }], draft, at('2026-12-01T17:00:00.000Z')) as RawData & {
      device_backup: { rejected: unknown[]; draft: unknown };
    };
    expect(out.sessions[record.session_id]).toBeDefined();
    expect(out.device_backup.rejected).toHaveLength(2);
    expect(out.device_backup.draft).toEqual(draft);
    const back = readBackup(JSON.parse(JSON.stringify(out)));
    expect(back?.rejected).toHaveLength(2);
    expect(back?.draft).toEqual(draft);
    expect(readBackup(data)).toBeNull();
  });
});

describe('sync rules', () => {
  it('replaces the confirmed file only with a higher revision that lost nothing', () => {
    const confirmed = { ...sample(), revision: 3 };
    expect(canReplace(null, confirmed)).toBe(true);
    expect(canReplace(confirmed, { ...confirmed, revision: 4 })).toBe(true);
    expect(canReplace(confirmed, { ...confirmed, revision: 3 })).toBe(false);
    const lost = { ...confirmed, revision: 9, performance_entries: confirmed.performance_entries.slice(1) };
    expect(canReplace(confirmed, lost)).toBe(false);
    expect(containsAll(confirmed, lost)).toBe(false);
    expect(looksRestored(confirmed, { ...confirmed, revision: 2 })).toBe(true);
    expect(looksRestored(confirmed, { ...confirmed, revision: 3 })).toBe(false);
  });

  it('cuts batches by count and size', () => {
    const items = Array.from({ length: 250 }, (_, i) => ({ id: i, record: { type: 'comment', exercise_id: 'x', text: 'y', updated_at: '' } as LogRecord }));
    expect(firstBatch(items)).toHaveLength(100);
    expect(firstBatch(items, 2 * (JSON.stringify(items[0].record).length + 1))).toHaveLength(2);
    // A single record always goes, so nothing blocks the outbox.
    expect(firstBatch(items, 1)).toHaveLength(1);
  });

  it('rebuilds what a restored server lacks, in dependency order', () => {
    const base = sample();
    const s1 = startWorkout(base, 'A', names, at('2026-12-01T16:00:00.000Z'), id);
    const e1 = finishExercise(s1.draft, 0, 'done', at('2026-12-01T16:10:00.000Z'), id);
    const c1 = finishExercise(e1.draft, 0, 'done', at('2026-12-01T16:20:00.000Z'), id);
    const end = endWorkout(c1.draft, at('2026-12-01T17:00:00.000Z'), at('2026-12-01T17:00:00.000Z'));
    const s2 = startWorkout(base, 'B', names, at('2026-12-02T16:00:00.000Z'), id);
    const e2 = finishExercise(s2.draft, 0, 'done', at('2026-12-02T16:10:00.000Z'), id);
    const gone = discardWorkout(e2.draft, at('2026-12-02T16:30:00.000Z'));
    const comment: LogRecord = { type: 'comment', exercise_id: 'leg_press', text: 'Neu', updated_at: '2026-12-02T17:00:00.000Z' };
    const confirmed = apply(base, [s1.record, e1.record, c1.record, end, s2.record, e2.record, gone, comment]);
    // The server was restored to the state before all of this.
    const records = recoveryRecords(confirmed, base);
    expect(records.map((r) => r.type)).toEqual(['session', 'session', 'entry', 'entry', 'entry', 'session', 'comment']);
    const restored = apply(base, records);
    expect(containsAll(confirmed, restored)).toBe(true);
    expect(restored.sessions[s2.record.session_id].status).toBe('retracted');
    expect(restored.sessions[s1.record.session_id]).toMatchObject({ status: 'completed', ended_at: end.ended_at });
    expect(recoveryRecords(confirmed, restored)).toEqual([]);
  });
});

describe('local times', () => {
  it('converts wall-clock times in the data time zone', () => {
    expect(zonedIso('2026-12-01', '17:05', 'Europe/Zurich')).toBe('2026-12-01T16:05:00.000Z');
    expect(zonedIso('2026-07-01', '17:05', 'Europe/Zurich')).toBe('2026-07-01T15:05:00.000Z');
    expect(timeIn('2026-12-01T16:05:00.000Z', 'Europe/Zurich')).toBe('17:05');
  });
});
