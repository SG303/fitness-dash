import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyRecords,
  checkBatch,
  checkFile,
  isExerciseId,
  nextTimestamp,
  type CommentRecord,
  type EntryRecord,
  type PlanRecord,
  type SessionRecord,
} from './records';
import type { RawData } from './types';

const S1 = '11111111-1111-4111-8111-111111111111';
const E1 = '22222222-2222-4222-8222-222222222221';
const E2 = '22222222-2222-4222-8222-222222222222';
const E3 = '22222222-2222-4222-8222-222222222223';

const empty = (): RawData => ({
  schema_version: 1,
  updated_at: '2026-11-10T18:00:00+01:00',
  timezone: 'Europe/Zurich',
  sessions: {},
  performance_entries: [],
  exercise_comments: {},
});

const session = (extra: Partial<SessionRecord> = {}): SessionRecord => ({
  type: 'session',
  session_id: S1,
  plan: 'A',
  workout_date: '2026-12-01',
  started_at: '2026-12-01T17:00:00.000Z',
  ended_at: null,
  status: 'in_progress',
  updated_at: '2026-12-01T17:00:00.000Z',
  ...extra,
});

const entry = (extra: Partial<EntryRecord> = {}): EntryRecord => ({
  type: 'entry',
  entry_id: E1,
  session_id: S1,
  workout_date: '2026-12-01',
  plan: 'A',
  exercise_id: 'leg_press',
  exercise_name: 'Beinpresse',
  plan_position: 1,
  entry_type: 'reported_performance',
  sets: [
    { set_number: 1, reps: 12, weight_kg: 50 },
    { set_number: 2, reps: 12, weight_kg: 50 },
  ],
  corrects_entry_id: null,
  ...extra,
});

const comment = (extra: Partial<CommentRecord> = {}): CommentRecord => ({
  type: 'comment',
  exercise_id: 'leg_press',
  text: 'Nächstes Mal 55 kg',
  updated_at: '2026-12-01T18:00:00.000Z',
  ...extra,
});

const planRecord = (extra: Partial<PlanRecord> = {}): PlanRecord => ({
  type: 'plan',
  plan: 'A',
  exercises: [{ exercise_id: 'leg_press', name: null, measurement: 'reps_weight', sets: 3 }],
  removed: false,
  updated_at: '2026-12-01T19:00:00.000Z',
  ...extra,
});

const statuses = (file: object, records: unknown[]) => applyRecords(file, records).results.map((r) => r.status);

describe('applyRecords', () => {
  it('answers a lost-response retry with duplicate, for every record type', () => {
    const records = [
      session(),
      entry(),
      entry({ entry_id: E2, corrects_entry_id: E1, sets: [{ set_number: 1, reps: 10, weight_kg: 50 }] }),
      session({ ended_at: '2026-12-01T18:00:00.000Z', status: 'completed', updated_at: '2026-12-01T18:00:00.000Z' }),
      comment(),
      comment({ text: 'Neu', updated_at: '2026-12-01T18:30:00.000Z' }),
      planRecord(),
      entry({ entry_id: E3, corrects_entry_id: E2, entry_type: 'retracted', sets: [] }),
    ];
    for (let i = 0; i < records.length; i += 1) {
      const first = applyRecords(empty(), records.slice(0, i + 1));
      expect(first.results.at(-1)).toEqual({ status: 'accepted' });
      // The client never saw the answer and sends the same record again.
      expect(applyRecords(first.file, [records[i]]).results).toEqual([{ status: 'duplicate' }]);
    }
  });

  it('derives the duration from start and end, and keeps historical ones', () => {
    const { file } = applyRecords(empty(), [
      session({ ended_at: '2026-12-01T18:05:00.000Z', status: 'completed' }),
    ]);
    expect(file.sessions[S1].duration_seconds).toBe(3900);
    const hermes = { ...empty(), sessions: { old: { session_id: 'old', plan: 'A', workout_date: '2026-11-01', status: 'completed', duration_seconds: 3000 } } };
    const later = applyRecords(hermes, [
      session({ session_id: 'old', workout_date: '2026-11-01', started_at: null, status: 'retracted' }),
    ]);
    expect(later.results[0].status).toBe('accepted');
    expect(later.file.sessions.old).toMatchObject({ status: 'retracted', duration_seconds: 3000 });
    // An implausible duration (forgotten end) is not derived.
    const long = applyRecords(empty(), [session({ ended_at: '2026-12-02T17:00:00.000Z', status: 'completed' })]);
    expect(long.file.sessions[S1].duration_seconds).toBeUndefined();
  });

  it('rejects older or equal updates with different content as stale', () => {
    const { file } = applyRecords(empty(), [session({ updated_at: '2026-12-01T17:30:00.000Z' })]);
    expect(statuses(file, [session({ status: 'retracted', updated_at: '2026-12-01T17:29:59.999Z' })])).toEqual(['rejected']);
    expect(statuses(file, [session({ status: 'retracted', updated_at: '2026-12-01T17:30:00.000Z' })])).toEqual(['rejected']);
    // Epoch comparison, not string order: +01:00 is one hour earlier than the same digits in UTC.
    expect(statuses(file, [session({ status: 'retracted', updated_at: '2026-12-01T18:30:00.001+01:00' })])).toEqual(['accepted']);
    const withComment = applyRecords(empty(), [comment()]).file;
    expect(statuses(withComment, [comment({ text: 'alt', updated_at: '2026-12-01T17:00:00.000Z' })])).toEqual(['rejected']);
    const withPlan = applyRecords(empty(), [planRecord()]).file;
    expect(statuses(withPlan, [planRecord({ removed: true, updated_at: '2026-12-01T18:00:00.000Z' })])).toEqual(['rejected']);
  });

  it('treats stored records without updated_at as older than any client value', () => {
    const hermes = { ...empty(), sessions: { old: { session_id: 'old', plan: 'A', workout_date: '2026-11-01', status: 'completed' } } };
    expect(statuses(hermes, [session({ session_id: 'old', workout_date: '2026-11-01', status: 'completed' })])).toEqual([
      'accepted',
    ]);
  });

  it('rejects an entry_id reused with other content', () => {
    const { file } = applyRecords(empty(), [session(), entry()]);
    expect(applyRecords(file, [entry({ sets: [{ set_number: 1, reps: 1, weight_kg: 1 }] })]).results[0]).toEqual({
      status: 'rejected',
      reason: 'entry_id already used',
    });
  });

  it('accepts entries only for known sessions that are not retracted', () => {
    expect(statuses(empty(), [entry()])).toEqual(['rejected']);
    expect(statuses(empty(), [session({ status: 'retracted' }), entry()])).toEqual(['accepted', 'rejected']);
    expect(statuses(empty(), [session(), entry({ entry_type: 'reported_skip', sets: [] })])).toEqual(['accepted', 'accepted']);
  });

  it('accepts a correction only at the end of a chain of the same session and exercise', () => {
    const { file } = applyRecords(empty(), [session(), entry(), entry({ entry_id: E2, corrects_entry_id: E1 })]);
    // A second successor of E1.
    expect(statuses(file, [entry({ entry_id: E3, corrects_entry_id: E1 })])).toEqual(['rejected']);
    // Another exercise.
    expect(statuses(file, [entry({ entry_id: E3, corrects_entry_id: E2, exercise_id: 'row' })])).toEqual(['rejected']);
    // Unknown target and self reference.
    expect(statuses(file, [entry({ entry_id: E3, corrects_entry_id: '33333333-3333-4333-8333-333333333333' })])).toEqual(['rejected']);
    expect(statuses(file, [entry({ entry_id: E3, corrects_entry_id: E3 })])).toEqual(['rejected']);
    expect(statuses(file, [entry({ entry_id: E3, corrects_entry_id: E2 })])).toEqual(['accepted']);
    // A retraction must correct something.
    expect(statuses(file, [entry({ entry_id: E3, entry_type: 'retracted', sets: [] })])).toEqual(['rejected']);
  });

  it('keeps the comment history like Hermes did', () => {
    const hermes = {
      ...empty(),
      exercise_comments: { leg_press: { exercise_id: 'leg_press', text: 'Alt', revision: 2, updated_at: '2026-11-10T18:00:00+01:00' } },
      comment_history: [{ exercise_id: 'leg_press', text: 'Uralt', revision: 1, updated_at: '2026-11-01T18:00:00+01:00' }],
    };
    const { file } = applyRecords(hermes, [comment()]);
    expect(file.exercise_comments.leg_press).toEqual({
      exercise_id: 'leg_press',
      text: 'Nächstes Mal 55 kg',
      revision: 3,
      updated_at: '2026-12-01T18:00:00.000Z',
    });
    expect(file.comment_history).toHaveLength(2);
    expect(file.comment_history[1]).toEqual({ exercise_id: 'leg_press', text: 'Alt', revision: 2, updated_at: '2026-11-10T18:00:00+01:00' });
    const cleared = applyRecords(file, [comment({ text: null, updated_at: '2026-12-02T18:00:00.000Z' })]).file;
    expect(cleared.exercise_comments.leg_press.text).toBeNull();
  });

  it('stores the derived plans when the first plan is edited', () => {
    const { file: base } = applyRecords(empty(), [
      session({ plan: 'B', status: 'completed' }),
      entry({ plan: 'B', exercise_id: 'row' }),
    ]);
    const { file, results } = applyRecords(base, [planRecord()]);
    expect(results[0].status).toBe('accepted');
    expect(Object.keys(file.plans ?? {}).sort()).toEqual(['A', 'B']);
    expect(file.plans?.B.exercises.map((e) => e.exercise_id)).toEqual(['row']);
  });

  it('does not fix a measurement guessed from the history', () => {
    // A new weighted exercise that was only skipped so far: the derived plan guesses "reps".
    const { file } = applyRecords(empty(), [
      session({ status: 'completed' }),
      entry({ exercise_id: 'new_press', entry_type: 'reported_skip', sets: [] }),
    ]);
    const plan = planRecord({ exercises: [{ exercise_id: 'new_press', name: 'Neu', measurement: 'reps_weight', sets: 3 }] });
    expect(applyRecords(file, [plan]).results).toEqual([{ status: 'accepted' }]);
    // Saving another plan first stores the derived ones; their guess still fixes nothing.
    const other = planRecord({ plan: 'B', exercises: [{ exercise_id: 'row', name: null, measurement: 'reps', sets: 3 }] });
    expect(applyRecords(file, [other, plan]).results.map((r) => r.status)).toEqual(['accepted', 'accepted']);
  });

  it('keeps the measurement of an exercise fixed', () => {
    const { file } = applyRecords(empty(), [planRecord()]);
    const changed = planRecord({
      plan: 'B',
      exercises: [{ exercise_id: 'leg_press', name: null, measurement: 'reps', sets: 3 }],
    });
    expect(applyRecords(file, [changed]).results[0]).toEqual({ status: 'rejected', reason: 'measurement of an exercise cannot change' });
  });

  it('rejects unknown fields, unsafe IDs and bad values', () => {
    const base = applyRecords(empty(), [session()]).file;
    expect(statuses(base, [{ ...entry(), extra: 1 }])).toEqual(['rejected']);
    expect(statuses(base, [entry({ entry_id: 'not-a-uuid' })])).toEqual(['rejected']);
    expect(statuses(base, [entry({ exercise_id: '__proto__' })])).toEqual(['rejected']);
    expect(statuses(base, [entry({ exercise_id: 'constructor' })])).toEqual(['rejected']);
    expect(statuses(base, [comment({ exercise_id: 'constructor' })])).toEqual(['rejected']);
    expect(statuses(base, [entry({ sets: [{ set_number: 1, reps: -1 }] })])).toEqual(['rejected']);
    expect(statuses(base, [entry({ sets: [] })])).toEqual(['rejected']);
    expect(statuses(base, [session({ session_id: 'gym-a-2026-12-01' })])).toEqual(['rejected']);
    expect(statuses(base, [session({ updated_at: '2026-12-01 17:00' })])).toEqual(['rejected']);
    expect(statuses(base, [session({ ended_at: '2026-12-01T16:00:00.000Z' })])).toEqual(['rejected']);
    expect(statuses(base, [planRecord({ plan: 'AA' })])).toEqual(['rejected']);
    expect(
      statuses(base, [planRecord({ exercises: [{ exercise_id: 'hasOwnProperty', name: 'x', measurement: 'reps', sets: 3 }] })]),
    ).toEqual(['rejected']);
    expect(statuses(base, [{ type: 'nope' }, null])).toEqual(['rejected', 'rejected']);
    expect(Object.prototype).not.toHaveProperty('text');
  });

  it('keeps every field of a Hermes file and fills no Hermes-only lists', () => {
    const hermes = JSON.parse(readFileSync('sample-data/trainingsdaten.json', 'utf8'));
    const [hermesSession] = Object.keys(hermes.sessions);
    const { file, results } = applyRecords(hermes, [
      session(),
      entry(),
      comment({ exercise_id: 'triceps_pushdown', text: 'Neu' }),
      session({
        session_id: hermesSession,
        plan: hermes.sessions[hermesSession].plan,
        workout_date: hermes.sessions[hermesSession].workout_date,
        started_at: null,
        status: 'completed',
      }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted', 'accepted']);
    // Everything that was there is still there, unchanged, except the fields the records own.
    expect(file.performance_entries.slice(0, -1)).toEqual(hermes.performance_entries);
    expect(file.sessions[hermesSession]).toMatchObject({ ...hermes.sessions[hermesSession], updated_at: session().updated_at });
    for (const id of Object.keys(hermes.sessions)) if (id !== hermesSession) expect(file.sessions[id]).toEqual(hermes.sessions[id]);
    expect(file.exercise_comments.reverse_fly).toEqual(hermes.exercise_comments.reverse_fly);
    expect(file.sessions[S1]).not.toHaveProperty('performance_entry_ids');
    const { sessions, performance_entries, exercise_comments, comment_history, ...rest } = file;
    void [sessions, performance_entries, exercise_comments, comment_history];
    const { sessions: s, performance_entries: p, exercise_comments: c, comment_history: h, ...restBefore } = hermes;
    void [s, p, c, h];
    expect(rest).toEqual(restBefore);
  });
});

describe('checks', () => {
  it('checks the batch envelope and the file', () => {
    expect(checkBatch({ base_revision: 0, records: [session()] })).toMatchObject({ recovery: false });
    expect(checkBatch({ base_revision: -1, records: [session()] })).toHaveProperty('error');
    expect(checkBatch({ base_revision: 0, records: [] })).toHaveProperty('error');
    expect(checkBatch({ base_revision: 0, records: [session()], x: 1 })).toHaveProperty('error');
    expect(checkFile(empty())).toBeNull();
    expect(checkFile({ ...empty(), schema_version: 2 })).toMatch(/schema_version/);
    expect(checkFile({ schema_version: 1, performance_entries: [] })).toMatch(/sessions/);
  });

  it('allows only safe exercise slugs', () => {
    expect(isExerciseId('leg_press_2')).toBe(true);
    for (const id of ['__proto__', '_a', 'a__b', 'a_', 'Leg', 'constructor', 'prototype', 'valueof', 'a-b', '']) {
      expect(isExerciseId(id)).toBe(false);
    }
  });

  it('makes client timestamps monotonic', () => {
    const now = Date.parse('2026-12-01T17:00:00.000Z');
    expect(nextTimestamp(null, now)).toBe('2026-12-01T17:00:00.000Z');
    expect(nextTimestamp('2026-12-01T17:00:00.000Z', now)).toBe('2026-12-01T17:00:00.001Z');
    // The clock went back: still later than the last value.
    expect(nextTimestamp('2026-12-01T18:00:00.000+01:00', now - 5000)).toBe('2026-12-01T17:00:00.001Z');
  });
});
