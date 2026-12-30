import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { API_KEY_MAX_COUNT, BEARER_TOKEN_PREFIX, SESSION_COOKIE, ensureSetupCode, hashToken, parseAuthorizationHeader } from './auth.ts';
import { PUBLIC_ROUTES, SCHEMAS } from './openapi.ts';
import { createHandler, type Options } from './server.ts';

const ORIGIN = 'https://fitness.example.com';
const PASS = 'strong-api-pass-1234';

let dir: string;
let file: string;
let weightFile: string;
let server: Server | null = null;
let handler: ReturnType<typeof createHandler> | null = null;
let base = '';
let clock = new Date('2026-11-10T18:30:00.000Z');

async function start(options: Partial<Options> = {}) {
  handler = createHandler({
    file,
    dataDir: dir,
    weightFile,
    version: '1.5.0',
    origin: ORIGIN,
    authRequired: true,
    now: () => clock,
    ...options,
  });
  server = createServer(handler);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return handler;
}

function cookieFrom(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  const match = new RegExp(`${SESSION_COOKIE}=([^;]+)`).exec(raw);
  return match ? `${SESSION_COOKIE}=${match[1]}` : '';
}

async function setupAndSignIn() {
  await ensureSetupCode(dir, handler!.authDb, () => {});
  const code = (await readFile(join(dir, 'setup-code'), 'utf8')).trim();
  const res = await fetch(`${base}/api/v1/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({ code, username: 'archer', password: PASS }),
  });
  expect(res.status).toBe(201);
  return cookieFrom(res);
}

async function createKey(cookie: string, name: string) {
  const res = await fetch(`${base}/api/v1/auth/keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, Cookie: cookie },
    body: JSON.stringify({ name }),
  });
  return { res, body: await res.json() };
}

/** Lightweight JSON Schema validator for OpenAPI contract assertions. */
function assertMatchesSchema(value: unknown, schema: Record<string, unknown>, path = '$') {
  if (typeof schema.$ref === 'string') {
    const name = schema.$ref.replace('#/components/schemas/', '');
    assertMatchesSchema(value, SCHEMAS[name], path);
    return;
  }
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (value === null) {
    expect(types, `${path} should allow null`).toContain('null');
    return;
  }
  if (types.length > 0) {
    const actual = Array.isArray(value) ? 'array' : typeof value;
    const matches = types.includes(actual) || (actual === 'number' && Number.isInteger(value) && types.includes('integer'));
    expect(matches, `${path} expected ${types.join('|')}, got ${actual}`).toBe(true);
  }
  if (schema.enum && Array.isArray(schema.enum)) {
    expect(schema.enum, `${path} enum`).toContain(value);
  }
  if (schema.const !== undefined) {
    expect(value, `${path} const`).toBe(schema.const);
  }
  if (typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    const obj = value as Record<string, unknown>;
    const props = schema.properties as Record<string, Record<string, unknown>>;
    for (const req of (schema.required as string[] | undefined) ?? []) {
      expect(Object.hasOwn(obj, req), `${path}.${req} missing`).toBe(true);
    }
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(obj)) {
        expect(Object.hasOwn(props, k), `${path}.${k} unexpected property`).toBe(true);
      }
    }
    for (const [k, propSchema] of Object.entries(props)) {
      if (Object.hasOwn(obj, k)) {
        assertMatchesSchema(obj[k], propSchema, `${path}.${k}`);
      }
    }
  }
  if (Array.isArray(value) && schema.items) {
    for (let i = 0; i < value.length; i += 1) {
      assertMatchesSchema(value[i], schema.items as Record<string, unknown>, `${path}[${i}]`);
    }
  }
}

beforeEach(async () => {
  clock = new Date('2026-11-10T18:30:00.000Z');
  dir = await mkdtemp(join(tmpdir(), 'fitness-api-'));
  file = join(dir, 'trainingsdaten.json');
  weightFile = join(dir, 'gewichtsdaten.json');
  await copyFile('sample-data/trainingsdaten.json', file);
  await copyFile('sample-data/gewichtsdaten.json', weightFile);
});

afterEach(async () => {
  if (handler) {
    await handler.drain();
    handler = null;
  }
  if (server) {
    await new Promise((resolve) => server!.close(resolve));
    server = null;
  }
  await rm(dir, { recursive: true, force: true });
});

describe('parseAuthorizationHeader (regex-free)', () => {
  it('parses valid Bearer fdash_ tokens and rejects malformed headers safely', () => {
    expect(parseAuthorizationHeader(undefined)).toEqual({ present: false });
    expect(parseAuthorizationHeader('')).toEqual({ present: true, token: null });
    expect(parseAuthorizationHeader('Bearer ')).toEqual({ present: true, token: null });
    expect(parseAuthorizationHeader('Basic dXNlcjpwYXNz')).toEqual({ present: true, token: null });
    expect(parseAuthorizationHeader('Bearer not_a_valid_prefix_1234567890')).toEqual({ present: true, token: null });
    expect(parseAuthorizationHeader('Bearer fdash_short')).toEqual({ present: true, token: null });
    expect(parseAuthorizationHeader('Bearer fdash_has space_1234567890123456')).toEqual({ present: true, token: null });
    expect(parseAuthorizationHeader(`Bearer fdash_${'a'.repeat(600)}`)).toEqual({ present: true, token: null });
    expect(parseAuthorizationHeader(['Bearer fdash_12345678901234567890'])).toEqual({ present: true, token: null });

    const valid = 'fdash_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-abc';
    expect(parseAuthorizationHeader(`Bearer ${valid}`)).toEqual({ present: true, token: valid });
    expect(parseAuthorizationHeader(`bearer ${valid}`)).toEqual({ present: true, token: valid });
  });
});

describe('read-only API keys, Bearer precedence and access levels', () => {
  it('creates fdash_ keys (SHA-256 only in DB), enforces max 30, throttles last_used_at, and revokes immediately', async () => {
    await start({ authRequired: true });
    const cookie = await setupAndSignIn();

    const { res, body } = await createKey(cookie, 'hermes-fitness');
    expect(res.status).toBe(201);
    const token = body.key as string;
    expect(token.startsWith(BEARER_TOKEN_PREFIX)).toBe(true);
    expect(token.length).toBeGreaterThanOrEqual(48);
    expect(body.name).toBe('hermes-fitness');

    // Only SHA-256 hash is stored in auth.db, never the plaintext token.
    expect(handler!.authDb.findApiKeyByHash(token)).toBeNull();
    expect(handler!.authDb.findApiKeyByHash(hashToken(token))).not.toBeNull();

    // First use records last_used_at.
    const r1 = await fetch(`${base}/api/v1/summary`, { headers: { Authorization: `Bearer ${body.key}` } });
    expect(r1.status).toBe(200);
    const list1 = await (await fetch(`${base}/api/v1/auth/keys`, { headers: { Cookie: cookie } })).json();
    expect(list1.keys).toHaveLength(1);
    expect(list1.keys[0].lastUsedAt).toBe('2026-11-10T18:30:00.000Z');
    expect(list1.keys[0]).not.toHaveProperty('key');
    expect(list1.keys[0]).not.toHaveProperty('key_hash');

    // Second use within 60 s does NOT rewrite last_used_at (throttled to 1x/min).
    clock = new Date('2026-11-10T18:30:25.000Z');
    expect((await fetch(`${base}/api/v1/training`, { headers: { Authorization: `Bearer ${body.key}` } })).status).toBe(200);
    const list2 = await (await fetch(`${base}/api/v1/auth/keys`, { headers: { Cookie: cookie } })).json();
    expect(list2.keys[0].lastUsedAt).toBe('2026-11-10T18:30:00.000Z');

    // After > 60 s, last_used_at updates.
    clock = new Date('2026-11-10T18:31:05.000Z');
    expect((await fetch(`${base}/api/v1/weight`, { headers: { Authorization: `Bearer ${body.key}` } })).status).toBe(200);
    const list3 = await (await fetch(`${base}/api/v1/auth/keys`, { headers: { Cookie: cookie } })).json();
    expect(list3.keys[0].lastUsedAt).toBe('2026-11-10T18:31:05.000Z');

    // Enforce max 30 keys.
    for (let i = 2; i <= API_KEY_MAX_COUNT; i += 1) {
      expect((await createKey(cookie, `key-${i}`)).res.status).toBe(201);
    }
    const over = await createKey(cookie, 'key-31');
    expect(over.res.status).toBe(409);
    expect(over.body.code).toBe('key_limit_reached');

    // Revoking takes immediate effect.
    const del = await fetch(`${base}/api/v1/auth/keys/${body.id}`, {
      method: 'DELETE',
      headers: { Origin: ORIGIN, Cookie: cookie },
    });
    expect(del.status).toBe(200);
    expect((await fetch(`${base}/api/v1/summary`, { headers: { Authorization: `Bearer ${body.key}` } })).status).toBe(401);
  });

  it('enforces read-only scope (200 on read routes without Origin, 403 on all session/write/internal routes) and Bearer-over-cookie precedence', async () => {
    await start({ authRequired: true });
    const cookie = await setupAndSignIn();
    const { body } = await createKey(cookie, 'reader');
    const bearer = { Authorization: `Bearer ${body.key}` };

    // All read routes work with valid Bearer key and NO Origin header.
    for (const path of [
      '/api/v1/training',
      '/data/trainingsdaten.json',
      '/api/v1/weight',
      '/data/gewichtsdaten.json',
      '/api/v1/summary',
      '/api/v1/openapi.json',
    ]) {
      expect((await fetch(`${base}${path}`, { headers: bearer })).status, `GET ${path}`).toBe(200);
    }

    // Read-only key is refused with 403 on all session, write, backup and internal (Withings) routes,
    // EVEN when a valid session cookie is also sent (Bearer wins over cookie).
    const both = { ...bearer, Cookie: cookie, Origin: ORIGIN, 'Content-Type': 'application/json' };
    expect((await fetch(`${base}/api/records`, { method: 'POST', headers: both, body: '{"base_revision":0,"records":[]}' })).status).toBe(403);
    expect((await fetch(`${base}/api/v1/records`, { method: 'POST', headers: both, body: '{"base_revision":0,"records":[]}' })).status).toBe(403);
    expect((await fetch(`${base}/api/v1/auth/keys`, { headers: { ...bearer, Cookie: cookie } })).status).toBe(403);
    expect((await fetch(`${base}/api/v1/auth/keys`, { method: 'POST', headers: both, body: '{"name":"x"}' })).status).toBe(403);
    expect((await fetch(`${base}/api/v1/auth/keys/1`, { method: 'DELETE', headers: both })).status).toBe(403);
    expect((await fetch(`${base}/api/v1/auth/logout`, { method: 'POST', headers: both })).status).toBe(403);
    expect((await fetch(`${base}/api/v1/auth/password`, { method: 'POST', headers: both, body: '{"currentPassword":"a","newPassword":"bbbbbbbbbb"}' })).status).toBe(403);
    expect((await fetch(`${base}/api/v1/auth/sessions/others`, { method: 'DELETE', headers: both })).status).toBe(403);
    expect((await fetch(`${base}/api/v1/backup/status`, { headers: { ...bearer, Cookie: cookie } })).status).toBe(403);
    expect((await fetch(`${base}/api/internal/auth-check`, { headers: { ...bearer, Cookie: cookie } })).status).toBe(403);

    // Invalid Bearer overrides a valid session cookie -> 401.
    expect(
      (await fetch(`${base}/api/v1/training`, { headers: { Cookie: cookie, Authorization: 'Bearer fdash_invalid_key_1234567890' } })).status,
    ).toBe(401);
    expect((await fetch(`${base}/api/internal/auth-check`, { headers: { Cookie: cookie, Authorization: 'Bearer ' } })).status).toBe(401);
  });

  it('rejects invalid, empty or revoked Bearer keys with 401 EVEN when AUTH_REQUIRED=false', async () => {
    await start({ authRequired: false });
    const cookie = await setupAndSignIn();
    const { body } = await createKey(cookie, 'temp');

    // Anonymous read is still open in 1.5.0 when AUTH_REQUIRED=false.
    expect((await fetch(`${base}/api/v1/training`)).status).toBe(200);
    expect((await fetch(`${base}/api/v1/summary`)).status).toBe(200);

    // Invalid or empty Bearer -> 401 even though AUTH_REQUIRED=false!
    expect((await fetch(`${base}/api/v1/training`, { headers: { Authorization: 'Bearer ' } })).status).toBe(401);
    expect((await fetch(`${base}/api/v1/summary`, { headers: { Authorization: 'Bearer fdash_wrong_0123456789abcdef' } })).status).toBe(401);

    // Valid read-only Bearer on session/write route -> 403 even when AUTH_REQUIRED=false!
    expect((await fetch(`${base}/api/v1/backup/status`, { headers: { Authorization: `Bearer ${body.key}` } })).status).toBe(403);
    expect((await fetch(`${base}/api/internal/auth-check`, { headers: { Authorization: `Bearer ${body.key}` } })).status).toBe(403);

    // Revoked Bearer -> 401 even when AUTH_REQUIRED=false!
    await fetch(`${base}/api/v1/auth/keys/${body.id}`, {
      method: 'DELETE',
      headers: { Origin: ORIGIN, Cookie: cookie },
    });
    expect((await fetch(`${base}/api/v1/training`, { headers: { Authorization: `Bearer ${body.key}` } })).status).toBe(401);
  });

  it('returns accurate training and optional weight summary on GET /api/v1/summary', async () => {
    await start({ authRequired: false });
    const res = await fetch(`${base}/api/v1/summary`);
    expect(res.status).toBe(200);
    const summary = await res.json();
    expect(summary.today).toBe('2026-11-10');
    expect(summary.weekStreak).toBe(18);
    expect(summary.monthWorkouts).toBe(3);
    expect(summary.nextPlan).toMatchObject({ plan: 'A', exerciseCount: 7 });
    expect(summary.lastWorkout).toMatchObject({ date: '2026-11-09', plan: 'B', daysAgo: 1 });
    expect(summary.weight).toMatchObject({ latestDate: '2026-11-09' });

    // Without weight file, weight is null and training summary still succeeds.
    await rm(weightFile);
    const withoutWeight = await (await fetch(`${base}/api/v1/summary`)).json();
    expect(withoutWeight.weight).toBeNull();
    expect(withoutWeight.weekStreak).toBe(18);
  });
});

describe('OpenAPI 3.1.0 contract', () => {
  it('documents every public route with its declared access level, omits /api/internal/*, and validates live responses', async () => {
    await start({ authRequired: true });
    const cookie = await setupAndSignIn();
    const { body: createdKey } = await createKey(cookie, 'contract-check');

    const specRes = await fetch(`${base}/api/v1/openapi.json`, {
      headers: { Authorization: `Bearer ${createdKey.key}` },
    });
    expect(specRes.status).toBe(200);
    const spec = await specRes.json();

    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.version).toBe('1.5.0');
    expect(spec.components.securitySchemes).toHaveProperty('bearerAuth');
    expect(spec.components.securitySchemes).toHaveProperty('sessionCookie');

    // Internal endpoints must never appear in OpenAPI.
    for (const p of Object.keys(spec.paths)) {
      expect(p.startsWith('/api/internal/')).toBe(false);
    }

    // Every registered public route exists in OpenAPI with matching access level & security.
    for (const route of PUBLIC_ROUTES) {
      const op = spec.paths[route.path]?.[route.method.toLowerCase()];
      expect(op, `${route.method} ${route.path} missing in OpenAPI`).toBeDefined();
      expect(op['x-access-level']).toBe(route.access);
      if (route.access === 'open') expect(op.security).toEqual([]);
      else if (route.access === 'read') expect(op.security).toEqual([{ sessionCookie: [] }, { bearerAuth: [] }]);
      else expect(op.security).toEqual([{ sessionCookie: [] }]);
    }

    // Validate real responses against their OpenAPI schemas.
    const checks: [string, string, Record<string, string>, string][] = [
      ['/api/health', 'get', {}, '200'],
      ['/api/v1/auth/session', 'get', { Cookie: cookie }, '200'],
      ['/api/v1/auth/keys', 'get', { Cookie: cookie }, '200'],
      ['/api/v1/backup/status', 'get', { Cookie: cookie }, '200'],
      ['/api/v1/summary', 'get', { Authorization: `Bearer ${createdKey.key}` }, '200'],
      ['/api/v1/training', 'get', { Authorization: `Bearer ${createdKey.key}` }, '200'],
      ['/api/v1/weight', 'get', { Authorization: `Bearer ${createdKey.key}` }, '200'],
    ];

    for (const [path, method, headers, status] of checks) {
      const res = await fetch(`${base}${path}`, { headers });
      expect(res.status, `${method.toUpperCase()} ${path}`).toBe(Number(status));
      const data = await res.json();
      const schema = spec.paths[path][method].responses[status].content['application/json'].schema;
      assertMatchesSchema(data, schema, path);
    }

    // Also validate POST /api/v1/auth/keys response against its 201 schema.
    const createdSchema = spec.paths['/api/v1/auth/keys'].post.responses['201'].content['application/json'].schema;
    assertMatchesSchema(createdKey, createdSchema, 'POST /api/v1/auth/keys');
  });
});
