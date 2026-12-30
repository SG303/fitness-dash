import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, flushFile, writeAtomic, type Options } from './server.ts';

const ORIGIN = 'https://fitness.example.com';
const S1 = '11111111-1111-4111-8111-111111111111';
const E1 = '22222222-2222-4222-8222-222222222221';
const E2 = '22222222-2222-4222-8222-222222222222';

const session = (extra: object = {}) => ({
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

const entry = (extra: object = {}) => ({
  type: 'entry',
  entry_id: E1,
  session_id: S1,
  workout_date: '2026-12-01',
  plan: 'A',
  exercise_id: 'leg_press',
  exercise_name: 'Beinpresse',
  plan_position: 1,
  entry_type: 'reported_performance',
  sets: [{ set_number: 1, reps: 12, weight_kg: 50 }],
  corrects_entry_id: null,
  ...extra,
});

let dir: string;
let file: string;
let server: Server;
let base: string;

async function start(options: Partial<Options> = {}) {
  server = createServer(
    createHandler({ file, version: '1.6.0', origin: ORIGIN, authRequired: false, now: () => new Date('2026-12-01T18:00:00.000Z'), ...options }),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${base}/api/records`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const onDisk = async () => JSON.parse(await readFile(file, 'utf8'));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fitness-log-'));
  file = join(dir, 'trainingsdaten.json');
  await copyFile('sample-data/trainingsdaten.json', file);
});

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

describe('log service', () => {
  it('writes accepted records, counts the revision up and answers with the file', async () => {
    await start();
    const res = await post({ base_revision: 0, records: [session(), entry()] });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.results).toEqual([{ status: 'accepted' }, { status: 'accepted' }]);
    expect(body.revision).toBe(1);
    const disk = await onDisk();
    expect(disk).toEqual(body.file);
    expect(disk.revision).toBe(1);
    expect(disk.updated_at).toBe('2026-12-01T18:00:00.000Z');
    expect(disk.performance_entries.at(-1).entry_id).toBe(E1);
    // No temp files are left behind.
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('answers a retry after a lost response with duplicate and writes nothing', async () => {
    await start();
    await post({ base_revision: 0, records: [session(), entry()] });
    // The client never got the answer: its confirmed revision is still 0.
    const res = await post({ base_revision: 0, records: [session(), entry()] });
    const body = await res.json();
    expect(body.results).toEqual([{ status: 'duplicate' }, { status: 'duplicate' }]);
    expect(body.revision).toBe(1);
    expect((await onDisk()).revision).toBe(1);
  });

  it('acknowledges nothing when the write fails, so the retry is accepted', async () => {
    let fail = true;
    await start({
      write: async (path, content) => {
        if (fail) throw new Error('disk full');
        await writeAtomic(path, content);
      },
    });
    const first = await post({ base_revision: 0, records: [session()] });
    expect(first.status).toBe(500);
    expect(await first.json()).not.toHaveProperty('results');
    fail = false;
    const second = await post({ base_revision: 0, records: [session()] });
    expect((await second.json()).results).toEqual([{ status: 'accepted' }]);
  });

  it('syncs to disk before acknowledging a retry whose first write failed after the rename', async () => {
    let failSync = true;
    const flushed: string[] = [];
    await start({
      write: async (path, content) => {
        await writeAtomic(path, content);
        // The directory sync failed: the new file is visible but maybe not durable.
        if (failSync) throw new Error('fsync failed');
      },
      flush: async (path) => {
        flushed.push(path);
        await flushFile(path);
      },
    });
    expect((await post({ base_revision: 0, records: [session()] })).status).toBe(500);
    failSync = false;
    const retry = await post({ base_revision: 0, records: [session()] });
    expect((await retry.json()).results).toEqual([{ status: 'duplicate' }]);
    expect(flushed).toEqual([file]);
  });

  it('never writes a revision it could not read back', async () => {
    const disk = await onDisk();
    await writeFile(file, JSON.stringify({ ...disk, revision: Number.MAX_SAFE_INTEGER - 1 }));
    await start();
    expect((await post({ base_revision: 0, records: [session()] })).status).toBe(200);
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    // A retry that writes nothing still answers duplicate.
    expect((await (await post({ base_revision: 0, records: [session()] })).json()).results).toEqual([{ status: 'duplicate' }]);
    // One more write would overflow: refused without touching the file.
    expect((await post({ base_revision: 0, records: [entry()] })).status).toBe(400);
    expect((await onDisk()).revision).toBe(Number.MAX_SAFE_INTEGER);
    await writeFile(file, JSON.stringify({ ...disk, revision: 1 }));
    const recovery = await post({ base_revision: Number.MAX_SAFE_INTEGER, recovery: true, records: [session()] });
    expect(recovery.status).toBe(400);
    expect((await onDisk()).revision).toBe(1);
  });

  it('is unhealthy with entries the rules cannot read', async () => {
    const disk = await onDisk();
    await writeFile(file, JSON.stringify({ ...disk, performance_entries: [...disk.performance_entries, null] }));
    await start();
    expect((await fetch(`${base}/api/health`)).status).toBe(503);
    expect((await post({ base_revision: 0, records: [session()] })).status).toBe(503);
    const { sets: _sets, ...noSets } = disk.performance_entries[0];
    void _sets;
    await writeFile(file, JSON.stringify({ ...disk, performance_entries: [noSets] }));
    expect((await fetch(`${base}/api/health`)).status).toBe(503);
  });

  it('stores no derived plans for a rejected plan record, and keeps extra plan fields', async () => {
    await start();
    // Valid in form, but its new exercise_id is unsafe: rejected after the plans were derived.
    const badPlan = {
      type: 'plan',
      plan: 'A',
      exercises: [{ exercise_id: 'constructor', name: null, measurement: 'reps', sets: 3 }],
      removed: false,
      updated_at: '2026-12-01T18:00:00.000Z',
    };
    const res = await (await post({ base_revision: 0, records: [badPlan, session()] })).json();
    expect(res.results.map((r: { status: string }) => r.status)).toEqual(['rejected', 'accepted']);
    expect(await onDisk()).not.toHaveProperty('plans');
    const disk = await onDisk();
    await writeFile(file, JSON.stringify({ ...disk, plans: { A: { exercises: [], removed: false, note: 'keep' } } }));
    const plan = { ...badPlan, exercises: [{ exercise_id: 'x', name: null, measurement: 'reps', sets: 3 }], updated_at: '2026-12-01T19:00:00.000Z' };
    expect((await (await post({ base_revision: 1, records: [plan] })).json()).results).toEqual([{ status: 'accepted' }]);
    expect((await onDisk()).plans.A).toMatchObject({ note: 'keep', removed: false });
  });

  it('finishes a running write before shutting down', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const handler = createHandler({
      file,
      origin: ORIGIN,
      authRequired: false,
      write: async (path, content) => {
        await gate;
        await writeAtomic(path, content);
      },
    });
    server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const pending = post({ base_revision: 0, records: [session()] });
    await new Promise((resolve) => setTimeout(resolve, 50));
    let drained = false;
    const drain = handler.drain().then(() => (drained = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(drained).toBe(false);
    // New requests are refused while draining.
    expect((await post({ base_revision: 0, records: [entry()] })).status).toBe(503);
    release();
    await drain;
    expect((await onDisk()).revision).toBe(1);
    // The answer was sent completely before drain resolved.
    const body = await (await pending).json();
    expect(body.results).toEqual([{ status: 'accepted' }]);
    expect(body.file.revision).toBe(1);
  });

  it('answers 409 when the server was restored to an older revision, and a recovery batch goes through', async () => {
    await start();
    await post({ base_revision: 0, records: [session()] });
    // The client confirmed revision 3 before the restore.
    const restored = await post({ base_revision: 3, records: [entry()] });
    expect(restored.status).toBe(409);
    expect(await restored.json()).toEqual({ error: 'server restored', revision: 1 });
    expect((await onDisk()).performance_entries.some((e: { entry_id: string }) => e.entry_id === E1)).toBe(false);
    const recovery = await post({ base_revision: 3, recovery: true, records: [session(), entry()] });
    const body = await recovery.json();
    expect(body.results).toEqual([{ status: 'duplicate' }, { status: 'accepted' }]);
    // Higher than anything the client has seen, so its replace rule takes the new file.
    expect(body.revision).toBe(4);
  });

  it('answers 503 and is unhealthy with a missing or broken file, and never creates one', async () => {
    await start();
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    await rm(file);
    const health = await fetch(`${base}/api/health`);
    expect(health.status).toBe(503);
    expect(await health.json()).toMatchObject({ status: 'unhealthy', error: 'data file missing' });
    expect((await post({ base_revision: 0, records: [session()] })).status).toBe(503);
    expect((await readdir(dir)).includes('trainingsdaten.json')).toBe(false);
    await writeFile(file, '{"schema_version": 1, "performance_entries": [');
    expect((await fetch(`${base}/api/health`)).status).toBe(503);
    expect((await post({ base_revision: 0, records: [session()] })).status).toBe(503);
    await writeFile(file, JSON.stringify({ schema_version: 2, sessions: {}, performance_entries: [] }));
    expect((await post({ base_revision: 0, records: [session()] })).status).toBe(503);
  });

  it('refuses other origins, cross-site requests, other content types and oversized bodies', async () => {
    await start();
    const body = { base_revision: 0, records: [session()] };
    expect((await post(body, { Origin: 'https://evil.example.com' })).status).toBe(403);
    expect((await post(body, { Origin: 'null' })).status).toBe(403);
    // Also the dev server, which has no fixed origin, refuses opaque/mismatched origins.
    server.close();
    await start({ origin: null });
    expect((await post(body, { Origin: 'null' })).status).toBe(403);
    expect((await post(body, { Origin: 'https://evil.example.com' })).status).toBe(403);
    expect((await post(body, { Origin: base, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    expect((await post(body, { Origin: base, 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await post('x'.repeat(300 * 1024), { Origin: base })).status).toBe(413);
    expect((await post('{nope', { Origin: base })).status).toBe(400);
    expect((await post({ base_revision: 0, records: [] }, { Origin: base })).status).toBe(400);
    expect((await fetch(`${base}/api/records`)).status).toBe(405);
    expect((await fetch(`${base}/api/other`)).status).toBe(404);
    expect((await onDisk()).revision).toBeUndefined();
  });

  it('rejects invalid records one by one and applies the rest', async () => {
    await start();
    const res = await post({
      base_revision: 0,
      records: [
        session(),
        entry({ exercise_id: '__proto__' }),
        entry({ entry_id: E2, corrects_entry_id: E2 }),
        entry(),
        session({ status: 'completed', updated_at: '2026-12-01T16:00:00.000Z' }),
      ],
    });
    const body = await res.json();
    expect(body.results.map((r: { status: string }) => r.status)).toEqual(['accepted', 'rejected', 'rejected', 'accepted', 'rejected']);
    expect(body.results[4].reason).toBe('stale');
  });

  it('keeps every field of a Hermes file after one record', async () => {
    await start();
    const before = await onDisk();
    await post({ base_revision: 0, records: [session()] });
    const after = await onDisk();
    const { sessions, revision, updated_at, ...rest } = after;
    const { sessions: s, updated_at: u, ...restBefore } = before;
    void [revision, updated_at, u];
    expect(rest).toEqual(restBefore);
    expect(sessions).toEqual({ ...s, [S1]: expect.objectContaining({ session_id: S1 }) });
  });

  it('serializes concurrent batches', async () => {
    await start();
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        post({ base_revision: 0, records: [session({ session_id: `11111111-1111-4111-8111-11111111111${i}` })] }).then((r) =>
          r.json(),
        ),
      ),
    );
    expect(results.map((r) => r.revision).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(Object.keys((await onDisk()).sessions)).toHaveLength(46 + 5);
  });

  it('reports status and version on /api/health without exposing revision or data', async () => {
    await start();
    const res = await fetch(`${base}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', version: '1.6.0' });
  });

  it('serves trainingsdaten.json and optional gewichtsdaten.json with private no-cache headers', async () => {
    const weightFile = join(dir, 'gewichtsdaten.json');
    await copyFile('sample-data/gewichtsdaten.json', weightFile);
    await start({ weightFile });

    const training = await fetch(`${base}/data/trainingsdaten.json`);
    expect(training.status).toBe(200);
    expect(training.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(training.headers.get('cache-control')).toBe('private, no-store');
    expect(await training.text()).toBe(await readFile(file, 'utf8'));

    const weight = await fetch(`${base}/data/gewichtsdaten.json`);
    expect(weight.status).toBe(200);
    expect(weight.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(weight.headers.get('cache-control')).toBe('private, no-store');
    expect(await weight.text()).toBe(await readFile(weightFile, 'utf8'));

    expect((await fetch(`${base}/data/trainingsdaten.json`, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${base}/data/gewichtsdaten.json`, { method: 'POST' })).status).toBe(405);

    await rm(weightFile);
    expect((await fetch(`${base}/data/gewichtsdaten.json`)).status).toBe(404);
    await rm(file);
    expect((await fetch(`${base}/data/trainingsdaten.json`)).status).toBe(404);
  });

  it('returns 404 for gewichtsdaten.json when WEIGHT_DIR is not configured', async () => {
    await start({ weightFile: null });
    expect((await fetch(`${base}/data/gewichtsdaten.json`)).status).toBe(404);
  });
});
