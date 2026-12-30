/**
 * Authentication primitives for the log service:
 * - One-time setup code stored in $DATA_DIR/setup-code (mode 0600)
 * - scrypt password hashing (N=16384, r=8, p=1, keylen=64) with timingSafeEqual
 * - Concurrency-safe rate limiter (per IP and per username, counted BEFORE scrypt)
 * - HttpOnly SameSite=Lax session cookies (90-day server inactivity TTL)
 * - Origin validation for mutating requests
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { chmod, open, readFile, unlink } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import type { AuthDb, SessionRow } from './db.ts';

export const SESSION_COOKIE = 'fitness_dash_session';
export const SETUP_CODE_FILENAME = 'setup-code';
export const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const SESSION_TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const COOKIE_MAX_AGE_SEC = 400 * 24 * 60 * 60; // 400 days (browser cap)
export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 1024;
export const USERNAME_RE = /^[a-zA-Z0-9._@-]{1,64}$/;
export const BEARER_TOKEN_PREFIX = 'fdash_';
export const API_KEY_MAX_COUNT = 30;
export const API_KEY_NAME_MAX = 80;
export const API_KEY_TOUCH_INTERVAL_MS = 60_000;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

export const RATE_LIMIT_MAX_ATTEMPTS = 5;
export const RATE_LIMIT_LOCKOUT_MS = 60_000;

function scryptAsync(password: string, salt: Buffer, keylen: number, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, { N, r, p, maxmem: SCRYPT_MAXMEM }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

/** Format: scrypt$N$r$p$<saltHex>$<hashHex> */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || N < 1024 || r < 1 || p < 1) return false;
  const salt = Buffer.from(parts[4], 'hex');
  const expected = Buffer.from(parts[5], 'hex');
  if (salt.length < 8 || expected.length < 16) return false;
  const derived = await scryptAsync(password, salt, expected.length, N, r, p);
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

// Precomputed static dummy hash (not a real password) so unknown usernames spend identical scrypt time.
let dummyHashPromise: Promise<string> | null = null;
export async function verifyDummyPassword(password: string): Promise<void> {
  dummyHashPromise ??= hashPassword('dummy-timing-equalizer-never-matches');
  const dummy = await dummyHashPromise;
  await verifyPassword(password, dummy);
}

/**
 * Hashes a high-entropy 256-bit random token (session token or bearer token)
 * with SHA-256 before database lookup/storage. User passwords always use scrypt.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Generates a 256-bit random read-only bearer token (hashed with SHA-256, like session tokens). */
export function newBearerToken(): string {
  return `${BEARER_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

/** Validates an API key name (trimmed 1..80 chars, no control characters). */
export function normalizeApiKeyName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > API_KEY_NAME_MAX) return null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  return trimmed;
}

/**
 * Parses an Authorization header WITHOUT regular expressions (ReDoS-free).
 * Returns `{ present: false }` when absent, `{ present: true, token }` when a
 * well-formed `Bearer fdash_...` token is present, or `{ present: true, token: null }`
 * when the header is empty, malformed or uses another scheme.
 */
export function parseAuthorizationHeader(
  header: string | string[] | undefined,
): { present: false } | { present: true; token: string | null } {
  if (header === undefined) return { present: false };
  if (Array.isArray(header) || header.length === 0 || header.length > 512) {
    return { present: true, token: null };
  }
  const space = header.indexOf(' ');
  if (space <= 0) return { present: true, token: null };
  const scheme = header.slice(0, space);
  if (scheme.toLowerCase() !== 'bearer') return { present: true, token: null };
  const token = header.slice(space + 1).trim();
  if (token.length < BEARER_TOKEN_PREFIX.length + 16 || token.length > 200) {
    return { present: true, token: null };
  }
  if (!token.startsWith(BEARER_TOKEN_PREFIX)) return { present: true, token: null };
  for (let i = 0; i < token.length; i += 1) {
    const c = token.charCodeAt(i);
    if (c <= 0x20 || c >= 0x7f) return { present: true, token: null };
  }
  return { present: true, token };
}

export type Principal =
  | { kind: 'invalid_bearer' }
  | { kind: 'api_key'; keyId: number; userId: number; username: string }
  | { kind: 'session'; session: SessionRow }
  | { kind: 'anonymous' };

/**
 * Resolves the caller's principal.
 * Rule: when an Authorization header is present, ONLY the Bearer key counts
 * (any session cookie is completely ignored). Updates last_used_at at most
 * once per minute.
 */
export function resolvePrincipal(req: IncomingMessage, authDb: AuthDb, now: Date): Principal {
  const authHeader = parseAuthorizationHeader(req.headers.authorization);
  if (authHeader.present) {
    if (!authHeader.token) return { kind: 'invalid_bearer' };
    const row = authDb.findApiKeyByHash(hashToken(authHeader.token));
    if (!row) return { kind: 'invalid_bearer' };
    const nowMs = now.getTime();
    const lastMs = row.last_used_at ? Date.parse(row.last_used_at) : 0;
    if (!lastMs || nowMs - lastMs >= API_KEY_TOUCH_INTERVAL_MS) {
      authDb.touchApiKey(row.id, now.toISOString());
    }
    return { kind: 'api_key', keyId: row.id, userId: row.user_id, username: row.username };
  }
  const session = resolveSession(req, authDb, now);
  if (session) return { kind: 'session', session };
  return { kind: 'anonymous' };
}

export function setupCodePath(dataDir: string): string {
  return join(dataDir, SETUP_CODE_FILENAME);
}

/**
 * Ensures $DATA_DIR/setup-code exists (mode 0600) while no user exists.
 * Logs ONLY the file path, never the code itself. Removes any leftover file once a user exists.
 */
export async function ensureSetupCode(dataDir: string, authDb: AuthDb, log: (line: string) => void = console.log): Promise<string | null> {
  const filePath = setupCodePath(dataDir);
  if (authDb.countUsers() > 0) {
    await unlink(filePath).catch(() => {});
    return null;
  }
  try {
    const existing = (await readFile(filePath, 'utf8')).trim();
    if (existing.length >= 16) {
      await chmod(filePath, 0o600).catch(() => {});
      log(`${new Date().toISOString()} INFO setup code ready at ${filePath}`);
      return filePath;
    }
  } catch {
    // Missing or unreadable; create a fresh one below.
  }

  const code = randomBytes(18).toString('base64url');
  try {
    const handle = await open(filePath, 'wx', 0o600);
    try {
      await handle.writeFile(`${code}\n`, { encoding: 'utf8' });
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
      await chmod(filePath, 0o600).catch(() => {});
    } else {
      throw e;
    }
  }
  await chmod(filePath, 0o600).catch(() => {});
  log(`${new Date().toISOString()} INFO setup code written to ${filePath}`);
  return filePath;
}

export async function verifySetupCode(dataDir: string, candidate: string): Promise<boolean> {
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  let stored: string;
  try {
    stored = (await readFile(setupCodePath(dataDir), 'utf8')).trim();
  } catch {
    return false;
  }
  if (!stored) return false;
  const a = createHash('sha256').update(trimmed).digest();
  const b = createHash('sha256').update(stored).digest();
  return timingSafeEqual(a, b);
}

export async function deleteSetupCode(dataDir: string): Promise<void> {
  await unlink(setupCodePath(dataDir)).catch(() => {});
}

interface Bucket {
  count: number;
  windowStart: number;
  lockedUntil: number;
}

/**
 * Concurrency-safe rate limiter: attempts are counted synchronously BEFORE
 * password verification, separately per client IP and per username.
 * After 5 attempts within 60 s, further attempts are blocked for 60 s.
 */
export class RateLimiter {
  private readonly byIp = new Map<string, Bucket>();
  private readonly byUser = new Map<string, Bucket>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  private checkBucket(map: Map<string, Bucket>, key: string, ts: number): number {
    const b = map.get(key);
    if (!b) return 0;
    if (b.lockedUntil > ts) return Math.ceil((b.lockedUntil - ts) / 1000);
    if (b.lockedUntil > 0 && b.lockedUntil <= ts) {
      map.delete(key);
      return 0;
    }
    if (ts - b.windowStart >= RATE_LIMIT_LOCKOUT_MS) {
      map.delete(key);
      return 0;
    }
    return 0;
  }

  private incrementBucket(map: Map<string, Bucket>, key: string, ts: number): void {
    let b = map.get(key);
    if (!b || (b.lockedUntil > 0 && b.lockedUntil <= ts) || ts - b.windowStart >= RATE_LIMIT_LOCKOUT_MS) {
      b = { count: 0, windowStart: ts, lockedUntil: 0 };
      map.set(key, b);
    }
    b.count += 1;
    if (b.count >= RATE_LIMIT_MAX_ATTEMPTS) {
      b.lockedUntil = ts + RATE_LIMIT_LOCKOUT_MS;
    }
    // Bound memory on long-running processes.
    if (map.size > 5000) {
      for (const [k, v] of map) {
        if (v.lockedUntil <= ts && ts - v.windowStart >= RATE_LIMIT_LOCKOUT_MS) map.delete(k);
      }
    }
  }

  /**
   * Reserves an attempt BEFORE scrypt runs. Returns `{ allowed: true }` or
   * `{ allowed: false, retryAfterSec }` if locked.
   */
  consume(ip: string, username?: string): { allowed: true } | { allowed: false; retryAfterSec: number } {
    const ts = this.now();
    const normIp = ip || 'unknown';
    const normUser = username ? username.trim().toLowerCase() : null;

    const ipWait = this.checkBucket(this.byIp, normIp, ts);
    const userWait = normUser ? this.checkBucket(this.byUser, normUser, ts) : 0;
    const wait = Math.max(ipWait, userWait);
    if (wait > 0) return { allowed: false, retryAfterSec: wait };

    this.incrementBucket(this.byIp, normIp, ts);
    if (normUser) this.incrementBucket(this.byUser, normUser, ts);
    return { allowed: true };
  }

  /** Clears failure counters after a successful authentication. */
  reset(ip: string, username?: string): void {
    const normIp = ip || 'unknown';
    this.byIp.delete(normIp);
    if (username) this.byUser.delete(username.trim().toLowerCase());
  }
}

export function getClientIp(req: IncomingMessage): string {
  const raw = req.socket?.remoteAddress ?? 'unknown';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) out[name] = value;
  }
  return out;
}

export function readSessionToken(req: IncomingMessage): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const raw = cookies[SESSION_COOKIE];
  return raw && raw.length >= 16 && raw.length <= 256 ? raw : null;
}

/**
 * Decides whether to set the Secure cookie attribute based on the browser's
 * Origin scheme (so direct HTTP on LAN/Tailscale and HTTPS behind a proxy both
 * work reliably), with X-Forwarded-Proto as fallback when Origin is absent.
 */
export function isHttpsRequest(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    try {
      return new URL(origin).protocol === 'https:';
    } catch {
      // Fall through.
    }
  }
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

export function buildSessionCookie(token: string, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${COOKIE_MAX_AGE_SEC}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie(secure: boolean): string {
  const parts = [`${SESSION_COOKIE}=`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Resolves and validates a session cookie against auth.db.
 * Deletes expired sessions and refreshes last_used_at / expires_at at most once per day.
 */
export function resolveSession(req: IncomingMessage, authDb: AuthDb, now: Date): SessionRow | null {
  const token = readSessionToken(req);
  if (!token) return null;
  const id = hashToken(token);
  const session = authDb.getSession(id);
  if (!session) return null;

  const nowMs = now.getTime();
  if (Date.parse(session.expires_at) <= nowMs) {
    authDb.deleteSession(id);
    return null;
  }
  if (nowMs - Date.parse(session.last_used_at) >= SESSION_TOUCH_INTERVAL_MS) {
    const nowIso = now.toISOString();
    const nextExpires = new Date(nowMs + SESSION_TTL_MS).toISOString();
    authDb.touchSession(id, nowIso, nextExpires);
    return { ...session, last_used_at: nowIso, expires_at: nextExpires };
  }
  return session;
}

/**
 * Validates Origin for mutating browser requests (POST/DELETE).
 * Allows an Origin whose host matches the request Host header (works over direct
 * LAN HTTP and behind reverse proxies preserving Host), or exact match with
 * configured APP_URL. Refuses missing, opaque ('null'), cross-site or mismatched origins.
 */
export function isOriginAllowed(req: IncomingMessage, configuredOrigin: string | null): boolean {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  const host = req.headers.host?.trim().toLowerCase();
  if (host && parsed.host.toLowerCase() === host) return true;
  if (configuredOrigin !== null && parsed.origin === configuredOrigin) return true;
  return false;
}
