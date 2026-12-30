/**
 * Log service: the only writer of trainingsdaten.json, owner of auth.db
 * (accounts, sessions & read-only API keys), OpenAPI 3.1.0 server, and daily
 * backup runner. Caddy forwards /api/* and /data/* here and calls
 * /api/internal/auth-check via forward_auth for /withings/*.
 *
 * Every public route is declared in log/openapi.ts with an explicit access
 * level (`open`, `read`, `session`) enforced by the central dispatcher here.
 * Training writes keep no state in memory: every batch reads trainingsdaten.json
 * inside the write lock and writes atomically before answering.
 */
import { randomBytes } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { todayIn } from '../src/lib/dates.ts';
import { WEIGHT_TEASER_WEEKS, buildModel, buildWeight, parseData, parseWeightData, weightPeriod } from '../src/lib/model.ts';
import { MAX_BATCH_BYTES, applyRecords, checkBatch, checkFile, revisionOf } from '../src/lib/records.ts';
import {
  API_KEY_MAX_COUNT,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  RateLimiter,
  SESSION_TTL_MS,
  USERNAME_RE,
  buildClearSessionCookie,
  buildSessionCookie,
  deleteSetupCode,
  ensureSetupCode,
  getClientIp,
  hashPassword,
  hashToken,
  isHttpsRequest,
  isOriginAllowed,
  newBearerToken,
  newSessionToken,
  normalizeApiKeyName,
  resolvePrincipal,
  verifyDummyPassword,
  verifyPassword,
  verifySetupCode,
  type Principal,
} from './auth.ts';
import { AuthDb, BackupManager, openAuthDb, type SessionRow } from './db.ts';
import { buildOpenApiDocument, matchPublicRoute, type RouteDef } from './openapi.ts';

export interface Options {
  /** Path of trainingsdaten.json. */
  file: string;
  /** Directory holding auth.db and setup-code; defaults to dirname(file). */
  dataDir?: string;
  /** Optional path of gewichtsdaten.json; null when Withings is not set up. */
  weightFile?: string | null;
  /** App version reported by GET /api/health and OpenAPI info.version. */
  version?: string;
  /** The app's configured origin (APP_URL / APP_ORIGIN). Null only for dev/test without fixed origin. */
  origin: string | null;
  /** Require a valid session or API key for protected routes. Default false in 1.5.0. */
  authRequired?: boolean;
  /** Existing AuthDb instance; when omitted, opens $dataDir/auth.db automatically. */
  authDb?: AuthDb;
  /** Directory for backups; defaults to $dataDir/backups. */
  backupDir?: string;
  /** Number of backups to retain; defaults to 14. */
  backupKeep?: number;
  /** IANA timezone for daily 03:00 backups; defaults to Europe/Zurich. */
  timeZone?: string;
  /** Existing BackupManager; when omitted, a new one is created (not scheduled unless started). */
  backupManager?: BackupManager;
  /** Create $dataDir/setup-code immediately on handler creation when no user exists. */
  initSetupCode?: boolean;
  /** Writes the new content; replaceable in tests to simulate a failing disk. */
  write?: (path: string, content: string) => Promise<void>;
  /** Syncs the file and its directory to disk; replaceable in tests. */
  flush?: (path: string) => Promise<void>;
  now?: () => Date;
  /** Optional test hook invoked after password verification and before the BEGIN IMMEDIATE commit. */
  onAfterVerifyPassword?: () => Promise<void> | void;
  /** Optional test hook to override client IP extraction. */
  clientIp?: (req: IncomingMessage) => string;
}

class HttpError extends Error {
  status: number;
  code: string;
  headers?: Record<string, string>;
  constructor(status: number, message: string, code = message, headers?: Record<string, string>) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

/** Temp file in the same directory → fsync → rename → fsync of the directory: the file is either old or new, also after a power loss. */
export async function writeAtomic(path: string, content: string): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await open(temp, 'wx', 0o644);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } catch (e) {
    await handle.close();
    await unlink(temp).catch(() => {});
    throw e;
  }
  await handle.close();
  try {
    await rename(temp, path);
  } catch (e) {
    await unlink(temp).catch(() => {});
    throw e;
  }
  await syncDir(path);
}

async function syncDir(path: string): Promise<void> {
  const dir = await open(dirname(path), 'r');
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}

/**
 * Syncs the file and its directory. Runs before answering a batch that wrote
 * nothing: an earlier write may have renamed the file but failed to sync the
 * directory, and its records must not be acknowledged before they are durable.
 */
export async function flushFile(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
  await syncDir(path);
}

/** Reads and checks the data file. The service never creates it: a missing or broken file is an operator error. */
export async function readData(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new HttpError(503, code === 'ENOENT' ? 'data file missing' : `data file unreadable (${code})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new HttpError(503, 'data file is not valid JSON');
  }
  const problem = checkFile(json);
  if (problem) throw new HttpError(503, `data file invalid: ${problem}`);
  return json as Record<string, unknown>;
}

function readBody(req: IncomingMessage, maxBytes = MAX_BATCH_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (declared > maxBytes) return reject(new HttpError(413, 'body too large'));
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new HttpError(413, 'body too large'));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isJsonContentType(req: IncomingMessage): boolean {
  const raw = req.headers['content-type'];
  if (!raw) return false;
  return raw.split(';')[0].trim().toLowerCase() === 'application/json';
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string | string[]> = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function sendFileJson(res: ServerResponse, body: Buffer) {
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
  });
  res.end(body);
}

async function readRawFile(path: string | null | undefined): Promise<Buffer> {
  if (!path) throw new HttpError(404, 'not found');
  try {
    return await readFile(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new HttpError(404, 'not found');
    throw new HttpError(503, `data file unreadable (${code})`);
  }
}

async function parseJsonBody(req: IncomingMessage, maxBytes = MAX_BATCH_BYTES): Promise<Record<string, unknown>> {
  if (!isJsonContentType(req)) throw new HttpError(415, 'content type must be application/json');
  const text = await readBody(req, maxBytes);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'body is not valid JSON');
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new HttpError(400, 'body must be a JSON object');
  }
  return json as Record<string, unknown>;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

export function createHandler(options: Options) {
  const write = options.write ?? writeAtomic;
  const flush = options.flush ?? flushFile;
  const now = options.now ?? (() => new Date());
  const version = options.version ?? 'dev';
  const authRequired = options.authRequired ?? false;
  const dataDir = options.dataDir ?? dirname(options.file);
  const backupDir = options.backupDir ?? join(dataDir, 'backups');
  const backupKeep = options.backupKeep ?? 14;
  const timeZone = options.timeZone ?? 'Europe/Zurich';
  const clientIp = options.clientIp ?? getClientIp;

  const ownsDb = !options.authDb;
  const authDb = options.authDb ?? openAuthDb(join(dataDir, 'auth.db'), { backupDir, now });
  const backupManager =
    options.backupManager ??
    new BackupManager({
      authDb,
      trainingFile: options.file,
      readTrainingData: readData,
      backupDir,
      keep: backupKeep,
      timeZone,
      now,
    });
  const rateLimiter = new RateLimiter(() => now().getTime());
  const openApiDoc = buildOpenApiDocument(version);

  if (options.initSetupCode) {
    void ensureSetupCode(dataDir, authDb, () => {}).catch((e) => {
      console.error(`${new Date().toISOString()} ERROR failed to initialize setup code: ${(e as Error).message}`);
    });
  }

  let queue: Promise<unknown> = Promise.resolve();
  let active = 0;
  let idle: (() => void) | null = null;
  let stopping = false;

  /** Writes run one after another; each sees the file the previous one wrote. */
  function serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  function requireOrigin(req: IncomingMessage) {
    if (!isOriginAllowed(req, options.origin)) throw new HttpError(403, 'origin not allowed', 'origin_not_allowed');
  }

  /**
   * Central access-level guard driven directly by the route's declaration in
   * log/openapi.ts. Enforces:
   * - Invalid/empty/revoked Bearer -> 401 (even when AUTH_REQUIRED=false)
   * - Valid read-only API key on `session` routes -> 403
   * - Origin checks on all mutating routes (and bad Origin always -> 403)
   */
  function enforceAccess(req: IncomingMessage, route: RouteDef): Principal {
    const isMutating = route.method === 'POST' || route.method === 'DELETE';

    // Always refuse an explicit cross-site or mismatched Origin header.
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      throw new HttpError(403, 'origin not allowed', 'origin_not_allowed');
    }
    if (req.headers.origin !== undefined && !isOriginAllowed(req, options.origin)) {
      throw new HttpError(403, 'origin not allowed', 'origin_not_allowed');
    }

    const principal = resolvePrincipal(req, authDb, now());

    if (route.access === 'open') {
      if (isMutating) requireOrigin(req);
      return principal;
    }

    // Any invalid/malformed/revoked Bearer header always yields 401, even when AUTH_REQUIRED=false.
    if (principal.kind === 'invalid_bearer') {
      throw new HttpError(401, 'unauthorized', 'unauthorized');
    }

    if (route.access === 'read') {
      if (principal.kind === 'api_key' || principal.kind === 'session') return principal;
      if (authRequired || !route.optionalWhenAuthDisabled) {
        throw new HttpError(401, 'unauthorized', 'unauthorized');
      }
      return principal;
    }

    // route.access === 'session'
    if (principal.kind === 'api_key') {
      throw new HttpError(403, 'insufficient permissions', 'insufficient_scope');
    }
    if (isMutating) requireOrigin(req);
    if (principal.kind === 'session') return principal;
    if (authRequired || !route.optionalWhenAuthDisabled) {
      throw new HttpError(401, 'unauthorized', 'unauthorized');
    }
    return principal;
  }

  function requireSessionFrom(principal: Principal): SessionRow {
    if (principal.kind !== 'session') throw new HttpError(401, 'unauthorized', 'unauthorized');
    return principal.session;
  }

  async function postRecords(req: IncomingMessage) {
    if (!isJsonContentType(req)) throw new HttpError(415, 'content type must be application/json');
    const text = await readBody(req, MAX_BATCH_BYTES);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'body is not valid JSON');
    }
    const batch = checkBatch(json);
    if ('error' in batch) throw new HttpError(400, batch.error);

    return serialized(async () => {
      const data = await readData(options.file);
      const revision = revisionOf(data);
      // A file older than what the client already confirmed: the server was restored from a backup.
      if (!batch.recovery && revision < batch.base_revision) return { status: 409, body: { error: 'server restored', revision } };
      const { file, results, changed } = applyRecords(data, batch.records);
      if (!changed && !batch.recovery) {
        await flush(options.file);
        return { status: 200, body: { results, revision, file: data } };
      }
      const next = (batch.recovery ? Math.max(revision, batch.base_revision) : revision) + 1;
      if (next > Number.MAX_SAFE_INTEGER) throw new HttpError(400, 'revision too large');
      file.revision = next;
      file.updated_at = now().toISOString();
      await write(options.file, `${JSON.stringify(file, null, 2)}\n`);
      return { status: 200, body: { results, revision: file.revision, file } };
    });
  }

  function getAuthSession(principal: Principal) {
    const session = principal.kind === 'session' ? principal.session : null;
    const setupRequired = authDb.countUsers() === 0;
    return {
      status: 200,
      body: {
        authenticated: session !== null,
        authRequired,
        setupRequired,
        username: session?.username ?? null,
      },
    };
  }

  async function postAuthSetup(req: IncomingMessage) {
    const body = await parseJsonBody(req, 8 * 1024);
    const ip = clientIp(req);
    const limit = rateLimiter.consume(ip);
    if (!limit.allowed) {
      throw new HttpError(429, 'too many attempts', 'rate_limited', { 'Retry-After': String(limit.retryAfterSec) });
    }
    if (authDb.countUsers() > 0) {
      throw new HttpError(409, 'account already exists', 'already_configured');
    }

    const code = typeof body.code === 'string' ? body.code : '';
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!USERNAME_RE.test(username)) {
      throw new HttpError(400, 'invalid username', 'invalid_username');
    }
    if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
      throw new HttpError(400, 'password too short', 'invalid_password');
    }
    const validCode = await verifySetupCode(dataDir, code);
    if (!validCode) {
      throw new HttpError(403, 'invalid setup code', 'invalid_setup_code');
    }

    const passwordHash = await hashPassword(password);
    const token = newSessionToken();
    const current = now();
    const nowIso = current.toISOString();
    const expiresIso = new Date(current.getTime() + SESSION_TTL_MS).toISOString();

    const created = authDb.createFirstUserWithSession({
      username,
      passwordHash,
      sessionId: hashToken(token),
      nowIso,
      expiresIso,
    });
    if (!created) {
      throw new HttpError(409, 'account already exists', 'already_configured');
    }

    await deleteSetupCode(dataDir);
    rateLimiter.reset(ip);
    return {
      status: 201,
      headers: { 'Set-Cookie': buildSessionCookie(token, isHttpsRequest(req)) },
      body: { authenticated: true, username },
    };
  }

  async function postAuthLogin(req: IncomingMessage) {
    const body = await parseJsonBody(req, 8 * 1024);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const ip = clientIp(req);

    // Rate-limit BEFORE running scrypt (concurrency-safe, per IP and per username).
    const limit = rateLimiter.consume(ip, username || undefined);
    if (!limit.allowed) {
      throw new HttpError(429, 'too many attempts', 'rate_limited', { 'Retry-After': String(limit.retryAfterSec) });
    }
    if (!username || !password || password.length > MAX_PASSWORD_LENGTH) {
      await verifyDummyPassword(password || 'invalid');
      throw new HttpError(401, 'invalid credentials', 'invalid_credentials');
    }

    const user = authDb.findUserByUsername(username);
    let valid = false;
    if (user) {
      valid = await verifyPassword(password, user.password_hash);
    } else {
      await verifyDummyPassword(password);
    }

    await options.onAfterVerifyPassword?.();

    if (!user || !valid) {
      throw new HttpError(401, 'invalid credentials', 'invalid_credentials');
    }

    const token = newSessionToken();
    const current = now();
    const nowIso = current.toISOString();
    const expiresIso = new Date(current.getTime() + SESSION_TTL_MS).toISOString();
    const issued = authDb.createSessionIfHashMatches({
      userId: user.id,
      expectedHash: user.password_hash,
      sessionId: hashToken(token),
      nowIso,
      expiresIso,
    });
    if (!issued) {
      throw new HttpError(401, 'invalid credentials', 'invalid_credentials');
    }

    rateLimiter.reset(ip, user.username);
    return {
      status: 200,
      headers: { 'Set-Cookie': buildSessionCookie(token, isHttpsRequest(req)) },
      body: { authenticated: true, username: user.username },
    };
  }

  function postAuthLogout(req: IncomingMessage, principal: Principal) {
    const session = requireSessionFrom(principal);
    authDb.deleteSession(session.id);
    return {
      status: 200,
      headers: {
        'Set-Cookie': buildClearSessionCookie(isHttpsRequest(req)),
        'Clear-Site-Data': '"cache"',
      },
      body: { ok: true },
    };
  }

  async function postAuthPassword(req: IncomingMessage, principal: Principal) {
    const session = requireSessionFrom(principal);
    const body = await parseJsonBody(req, 8 * 1024);
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    if (newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > MAX_PASSWORD_LENGTH) {
      throw new HttpError(400, 'password too short', 'invalid_password');
    }
    const user = authDb.findUserById(session.user_id);
    if (!user) throw new HttpError(401, 'unauthorized', 'unauthorized');

    const valid = await verifyPassword(currentPassword, user.password_hash);
    if (!valid) throw new HttpError(401, 'current password incorrect', 'invalid_password');

    const newHash = await hashPassword(newPassword);
    await options.onAfterVerifyPassword?.();

    const outcome = authDb.changePasswordIfHashMatches({
      userId: user.id,
      sessionId: session.id,
      expectedHash: user.password_hash,
      newHash,
      nowIso: now().toISOString(),
    });
    if (outcome === 'session_missing') throw new HttpError(401, 'unauthorized', 'unauthorized');
    if (outcome === 'mismatch') throw new HttpError(409, 'password changed concurrently', 'password_changed');
    return { status: 200, body: { ok: true } };
  }

  function deleteOtherSessions(principal: Principal) {
    const session = requireSessionFrom(principal);
    const revoked = authDb.deleteOtherSessions(session.user_id, session.id);
    return { status: 200, body: { ok: true, revoked } };
  }

  function getApiKeys(principal: Principal) {
    const session = requireSessionFrom(principal);
    const rows = authDb.listApiKeys(session.user_id);
    return {
      status: 200,
      body: {
        keys: rows.map((k) => ({
          id: k.id,
          name: k.name,
          createdAt: k.created_at,
          lastUsedAt: k.last_used_at,
        })),
      },
    };
  }

  async function postApiKey(req: IncomingMessage, principal: Principal) {
    const session = requireSessionFrom(principal);
    const body = await parseJsonBody(req, 4 * 1024);
    const name = normalizeApiKeyName(body.name);
    if (!name) {
      throw new HttpError(400, 'invalid key name', 'invalid_key_name');
    }
    // High-entropy 256-bit random bearer token; hashed with SHA-256 like session tokens.
    const token = newBearerToken();
    const createdAt = now().toISOString();
    const created = authDb.createApiKey({
      userId: session.user_id,
      name,
      keyHash: hashToken(token),
      createdAt,
      maxKeys: API_KEY_MAX_COUNT,
    });
    if (!created) {
      throw new HttpError(409, 'api key limit reached', 'key_limit_reached');
    }
    return {
      status: 201,
      body: {
        id: created.id,
        name,
        key: token,
        createdAt,
      },
    };
  }

  function deleteApiKey(principal: Principal, rawId: string) {
    const session = requireSessionFrom(principal);
    if (!/^\d+$/.test(rawId)) throw new HttpError(404, 'not found');
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(404, 'not found');
    const deleted = authDb.deleteApiKey(id, session.user_id);
    if (deleted === 0) throw new HttpError(404, 'not found');
    return { status: 200, body: { ok: true } };
  }

  async function getSummary() {
    const raw = await readData(options.file);
    const parsed = parseData(raw);
    const current = now();
    const today = todayIn(parsed.timezone, current);
    const model = buildModel(parsed, today);

    let weightSummary: {
      updatedAt: string;
      latestDate: string;
      latestKg: number;
      trendKg: number;
      change4wKg: number | null;
    } | null = null;

    if (options.weightFile) {
      try {
        const wRaw = JSON.parse(await readFile(options.weightFile, 'utf8'));
        const wParsed = parseWeightData(wRaw);
        const wModel = buildWeight(wParsed, todayIn(wParsed.timezone, current));
        if (wModel.days.length > 0) {
          const latest = wModel.days[wModel.days.length - 1];
          const period = weightPeriod(wModel, WEIGHT_TEASER_WEEKS, null);
          weightSummary = {
            updatedAt: wModel.updatedAt,
            latestDate: latest.date,
            latestKg: round1(latest.weight),
            trendKg: round1(latest.trend),
            change4wKg: period.change !== null ? round1(period.change) : null,
          };
        }
      } catch {
        // Weight is optional; a missing or unreadable weight file never breaks training summary.
      }
    }

    const last = model.lastWorkout;
    return {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
      body: {
        today: model.today,
        timezone: model.timeZone,
        updatedAt: model.updatedAt,
        weekStreak: model.weekStreak,
        monthWorkouts: model.monthWorkouts,
        weekVolumeKg: Math.round(model.weekVolume),
        averageDurationMin: model.averageDuration !== null ? Math.round(model.averageDuration / 60) : null,
        lastWorkout: last
          ? {
              id: last.id,
              date: last.date,
              plan: last.plan,
              daysAgo: model.daysSinceLast ?? 0,
              volumeKg: Math.round(last.volume),
              durationMin: last.duration !== null ? Math.round(last.duration / 60) : null,
              exerciseCount: last.entries.length,
            }
          : null,
        nextPlan: model.next
          ? {
              plan: model.next.plan,
              exerciseCount: model.next.items.length,
              notesCount: model.next.items.filter((i) => i.comment).length,
            }
          : null,
        weight: weightSummary,
      },
    };
  }

  function internalAuthCheck(req: IncomingMessage) {
    // Only browser sessions are accepted here (never API keys).
    const principal = resolvePrincipal(req, authDb, now());
    if (principal.kind === 'invalid_bearer') {
      return { status: 401, body: { error: 'unauthorized' } };
    }
    if (principal.kind === 'api_key') {
      return { status: 403, body: { error: 'insufficient permissions', code: 'insufficient_scope' } };
    }
    if (principal.kind === 'session') {
      return { status: 200, body: { ok: true, username: principal.session.username } };
    }
    if (!authRequired) return { status: 200, body: { ok: true } };
    return { status: 401, body: { error: 'unauthorized' } };
  }

  function getBackupStatus() {
    return { status: 200, body: backupManager.getStatus() };
  }

  async function health() {
    try {
      await readData(options.file);
      authDb.ping();
      return { status: 200, body: { status: 'ok', version } };
    } catch (e) {
      return { status: 503, body: { status: 'unhealthy', version, error: (e as Error).message } };
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    active += 1;
    try {
      if (stopping) {
        res.setHeader('Connection', 'close');
        sendJson(res, 503, { error: 'shutting down' });
      } else {
        await route(req, res);
      }
      // A request counts until its answer is fully handed to the system, or the client is gone.
      if (!res.writableFinished && !res.destroyed) {
        await new Promise<void>((resolve) => {
          res.once('finish', resolve);
          res.once('close', resolve);
        });
      }
    } finally {
      active -= 1;
      if (active === 0) idle?.();
    }
  }

  /**
   * For a graceful shutdown: refuses new requests, stops the backup timer,
   * resolves once every running request has written its data and sent its
   * answer, and closes the auth database if owned by this handler.
   */
  handle.drain = async (): Promise<void> => {
    stopping = true;
    backupManager.stop();
    while (active > 0) await new Promise<void>((resolve) => (idle = resolve));
    await queue;
    if (ownsDb) authDb.close();
  };

  handle.authDb = authDb;
  handle.backupManager = backupManager;

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    try {
      // Internal-only endpoint for Caddy forward_auth (blocked externally with 404).
      if (path === '/api/internal/auth-check') {
        if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
        const check = internalAuthCheck(req);
        sendJson(res, check.status, check.body);
        return;
      }

      const match = matchPublicRoute(req.method, path);
      if (match.status === 'method_not_allowed') throw new HttpError(405, 'method not allowed');
      if (match.status === 'not_found') throw new HttpError(404, 'not found');

      const principal = enforceAccess(req, match.route);

      if (match.route.id === 'trainingV1' || match.route.id === 'trainingLegacy') {
        sendFileJson(res, await readRawFile(options.file));
        return;
      }
      if (match.route.id === 'weightV1' || match.route.id === 'weightLegacy') {
        sendFileJson(res, await readRawFile(options.weightFile));
        return;
      }

      let result: { status: number; body: unknown; headers?: Record<string, string | string[]> };
      switch (match.route.id) {
        case 'health':
          result = await health();
          break;
        case 'authSession':
          result = getAuthSession(principal);
          break;
        case 'authSetup':
          result = await postAuthSetup(req);
          break;
        case 'authLogin':
          result = await postAuthLogin(req);
          break;
        case 'authLogout':
          result = postAuthLogout(req, principal);
          break;
        case 'authPassword':
          result = await postAuthPassword(req, principal);
          break;
        case 'authRevokeOthers':
          result = deleteOtherSessions(principal);
          break;
        case 'authKeysList':
          result = getApiKeys(principal);
          break;
        case 'authKeysCreate':
          result = await postApiKey(req, principal);
          break;
        case 'authKeysDelete':
          result = deleteApiKey(principal, match.params.id);
          break;
        case 'backupStatus':
          result = getBackupStatus();
          break;
        case 'summaryV1':
          result = await getSummary();
          break;
        case 'openapiV1':
          result = { status: 200, headers: { 'Cache-Control': 'private, no-store' }, body: openApiDoc };
          break;
        case 'recordsV1':
        case 'recordsLegacy':
          result = await postRecords(req);
          break;
        default:
          throw new HttpError(404, 'not found');
      }

      if (result.status === 503) console.error(`Unhealthy: ${(result.body as { error: string }).error}`);
      sendJson(res, result.status, result.body, result.headers);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status >= 500) console.error(e);
      const headers = e instanceof HttpError && e.headers ? e.headers : {};
      const payload =
        e instanceof HttpError
          ? { error: e.message, ...(e.code !== e.message && { code: e.code }) }
          : { error: 'write failed' };
      sendJson(res, status, payload, headers);
    }
  }

  return handle;
}
