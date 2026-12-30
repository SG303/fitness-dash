/**
 * Auth SQLite store (node:sqlite) and daily backup manager.
 *
 * All direct node:sqlite access lives in this single module so the driver can
 * be swapped in one place if needed. Training and weight histories remain JSON
 * files (schema_version 1); only account, session and API-key state lives in
 * $DATA_DIR/auth.db.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface Migration {
  version: number;
  sql: string;
}

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  created_at: string;
}

export interface SessionRow {
  id: string;
  user_id: number;
  username: string;
  created_at: string;
  last_used_at: string;
  expires_at: string;
}

export interface ApiKeyRow {
  id: number;
  name: string;
  user_id: number;
  username: string;
  created_at: string;
  last_used_at: string | null;
}

export interface ApiKeySummary {
  id: number;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

export interface BackupStatus {
  lastBackupAt: string | null;
  ok: boolean;
  error: string | null;
  count: number;
  keep: number;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        last_used_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE INDEX idx_sessions_user_id ON sessions(user_id);
      CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);

      CREATE TABLE api_keys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        key_hash TEXT UNIQUE NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );

      CREATE INDEX idx_api_keys_user_id ON api_keys(user_id);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
];

function escapeSqlString(value: string): string {
  return value.replaceAll("'", "''");
}

function configureConnection(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
}

function userVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
  return Number(row?.user_version ?? 0);
}

/** Opens a standalone SQLite file and runs PRAGMA integrity_check. */
export function verifySqliteIntegrity(filePath: string): boolean {
  const check = new DatabaseSync(filePath, { readOnly: true });
  try {
    const row = check.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
    return row?.integrity_check === 'ok';
  } finally {
    check.close();
  }
}

function formatBackupStamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z').replaceAll(':', '-');
}

function parseBackupStamp(name: string): Date | null {
  const match = /^backup-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z$/.exec(name);
  if (!match) return null;
  const parsed = new Date(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.000Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export interface OpenAuthDbOptions {
  /** Where pre-migration backups are written before applying pending migrations. */
  backupDir: string;
  /** Override migrations list (used in tests to verify pre-migration backup behavior). */
  migrations?: readonly Migration[];
  now?: () => Date;
}

export class AuthDb {
  readonly path: string;
  readonly existedBeforeOpen: boolean;
  private db: DatabaseSync;

  constructor(path: string, db: DatabaseSync, existedBeforeOpen = false) {
    this.path = path;
    this.db = db;
    this.existedBeforeOpen = existedBeforeOpen;
  }

  /** Reads a metadata value from app_meta (or null if unset). */
  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as { value?: string } | undefined;
    return typeof row?.value === 'string' ? row.value : null;
  }

  /** Stores or updates a metadata value in app_meta. */
  setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  /** Lightweight liveness check used by GET /api/health. */
  ping(): void {
    const row = this.db.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
    if (row?.ok !== 1) throw new Error('auth database ping failed');
  }

  close(): void {
    this.db.close();
  }

  /** Writes a consistent standalone copy using VACUUM INTO and checks its integrity. */
  vacuumInto(targetPath: string): void {
    if (existsSync(targetPath)) throw new Error('backup target already exists');
    this.db.exec(`VACUUM INTO '${escapeSqlString(targetPath)}'`);
    if (!verifySqliteIntegrity(targetPath)) {
      throw new Error('backup integrity check failed');
    }
  }

  countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count?: number } | undefined;
    return Number(row?.count ?? 0);
  }

  listUsers(): Pick<UserRow, 'id' | 'username' | 'created_at'>[] {
    return this.db.prepare('SELECT id, username, created_at FROM users ORDER BY id ASC').all() as unknown as Pick<
      UserRow,
      'id' | 'username' | 'created_at'
    >[];
  }

  findUserByUsername(username: string): UserRow | null {
    const row = this.db
      .prepare('SELECT id, username, password_hash, created_at FROM users WHERE lower(username) = lower(?)')
      .get(username) as UserRow | undefined;
    return row ?? null;
  }

  findUserById(id: number): UserRow | null {
    const row = this.db
      .prepare('SELECT id, username, password_hash, created_at FROM users WHERE id = ?')
      .get(id) as UserRow | undefined;
    return row ?? null;
  }

  /** Runs a function inside a BEGIN IMMEDIATE transaction. */
  private runImmediate<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Already rolled back.
      }
      throw e;
    }
  }

  /**
   * Creates the first user and its initial session atomically.
   * Returns null if an account was already created (race protection).
   */
  createFirstUserWithSession(params: {
    username: string;
    passwordHash: string;
    sessionId: string;
    nowIso: string;
    expiresIso: string;
  }): { userId: number } | null {
    return this.runImmediate(() => {
      if (this.countUsers() > 0) return null;
      const inserted = this.db
        .prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
        .run(params.username, params.passwordHash, params.nowIso);
      const userId = Number(inserted.lastInsertRowid);
      this.db
        .prepare('INSERT INTO sessions (id, user_id, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?)')
        .run(params.sessionId, userId, params.nowIso, params.nowIso, params.expiresIso);
      return { userId };
    });
  }

  /**
   * Issues a session only if the stored password_hash still matches what was
   * verified outside the transaction (prevents login/password-change race).
   */
  createSessionIfHashMatches(params: {
    userId: number;
    expectedHash: string;
    sessionId: string;
    nowIso: string;
    expiresIso: string;
  }): boolean {
    return this.runImmediate(() => {
      const current = this.db
        .prepare('SELECT password_hash FROM users WHERE id = ?')
        .get(params.userId) as { password_hash?: string } | undefined;
      if (!current || current.password_hash !== params.expectedHash) return false;
      this.db
        .prepare('INSERT INTO sessions (id, user_id, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?)')
        .run(params.sessionId, params.userId, params.nowIso, params.nowIso, params.expiresIso);
      return true;
    });
  }

  /**
   * Updates the password hash only if the stored hash still matches and the
   * calling session still exists; ends all other sessions in the same tx.
   */
  changePasswordIfHashMatches(params: {
    userId: number;
    sessionId: string;
    expectedHash: string;
    newHash: string;
    nowIso: string;
  }): 'ok' | 'mismatch' | 'session_missing' {
    return this.runImmediate(() => {
      const sess = this.db
        .prepare('SELECT id, expires_at FROM sessions WHERE id = ? AND user_id = ?')
        .get(params.sessionId, params.userId) as { id?: string; expires_at?: string } | undefined;
      if (!sess || !sess.expires_at || Date.parse(sess.expires_at) <= Date.parse(params.nowIso)) {
        return 'session_missing';
      }
      const current = this.db
        .prepare('SELECT password_hash FROM users WHERE id = ?')
        .get(params.userId) as { password_hash?: string } | undefined;
      if (!current || current.password_hash !== params.expectedHash) return 'mismatch';
      this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(params.newHash, params.userId);
      this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(params.userId, params.sessionId);
      return 'ok';
    });
  }

  /** Resets a user's password (CLI) and revokes every session for that user. */
  resetPasswordAndRevokeAll(userId: number, newHash: string): number {
    return this.runImmediate(() => {
      this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, userId);
      const deleted = this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      return Number(deleted.changes);
    });
  }

  getSession(sessionId: string): SessionRow | null {
    const row = this.db
      .prepare(
        `SELECT s.id, s.user_id, u.username, s.created_at, s.last_used_at, s.expires_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id = ?`,
      )
      .get(sessionId) as SessionRow | undefined;
    return row ?? null;
  }

  touchSession(sessionId: string, lastUsedIso: string, expiresIso: string): void {
    this.db
      .prepare('UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE id = ?')
      .run(lastUsedIso, expiresIso, sessionId);
  }

  deleteSession(sessionId: string): number {
    const res = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    return Number(res.changes);
  }

  deleteOtherSessions(userId: number, keepSessionId: string): number {
    const res = this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, keepSessionId);
    return Number(res.changes);
  }

  deleteExpiredSessions(nowIso: string): number {
    const res = this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
    return Number(res.changes);
  }

  listApiKeys(userId: number): ApiKeySummary[] {
    return this.db
      .prepare('SELECT id, name, created_at, last_used_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC, id DESC')
      .all(userId) as unknown as ApiKeySummary[];
  }

  /**
   * Creates an API key if the user has fewer than maxKeys keys.
   * Returns null when the per-user key limit has been reached.
   */
  createApiKey(params: {
    userId: number;
    name: string;
    keyHash: string;
    createdAt: string;
    maxKeys: number;
  }): { id: number } | null {
    return this.runImmediate(() => {
      const row = this.db
        .prepare('SELECT COUNT(*) AS count FROM api_keys WHERE user_id = ?')
        .get(params.userId) as { count?: number } | undefined;
      if (Number(row?.count ?? 0) >= params.maxKeys) return null;
      const inserted = this.db
        .prepare('INSERT INTO api_keys (name, key_hash, user_id, created_at) VALUES (?, ?, ?, ?)')
        .run(params.name, params.keyHash, params.userId, params.createdAt);
      return { id: Number(inserted.lastInsertRowid) };
    });
  }

  findApiKeyByHash(keyHash: string): ApiKeyRow | null {
    const row = this.db
      .prepare(
        `SELECT k.id, k.name, k.user_id, u.username, k.created_at, k.last_used_at
         FROM api_keys k
         JOIN users u ON u.id = k.user_id
         WHERE k.key_hash = ?`,
      )
      .get(keyHash) as ApiKeyRow | undefined;
    return row ?? null;
  }

  touchApiKey(id: number, lastUsedIso: string): void {
    this.db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(lastUsedIso, id);
  }

  deleteApiKey(id: number, userId: number): number {
    const res = this.db.prepare('DELETE FROM api_keys WHERE id = ? AND user_id = ?').run(id, userId);
    return Number(res.changes);
  }
}

/**
 * Opens $DATA_DIR/auth.db, configures WAL/FK/busy_timeout, backs up before any
 * pending migrations on an existing database, and runs migrations in order.
 */
export function openAuthDb(dbPath: string, options: OpenAuthDbOptions): AuthDb {
  const migrations = options.migrations ?? MIGRATIONS;
  const now = options.now ?? (() => new Date());
  const existed = existsSync(dbPath) && statSync(dbPath).size > 0;

  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    configureConnection(db);
    const current = userVersion(db);
    const pending = migrations.filter((m) => m.version > current).sort((a, b) => a.version - b.version);

    if (pending.length > 0 && existed) {
      // Mandatory pre-migration backup: abort startup if the backup fails.
      mkdirSync(options.backupDir, { recursive: true });
      const targetVersion = pending[pending.length - 1].version;
      const stamp = formatBackupStamp(now());
      const prePath = join(options.backupDir, `pre-migration-v${current}-to-v${targetVersion}-${stamp}.db`);
      db.exec(`VACUUM INTO '${escapeSqlString(prePath)}'`);
      if (!verifySqliteIntegrity(prePath)) {
        throw new Error('pre-migration backup integrity check failed');
      }
    }

    for (const migration of pending) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(migration.sql);
        db.exec(`PRAGMA user_version = ${migration.version}`);
        db.exec('COMMIT');
      } catch (e) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Already rolled back.
        }
        throw e;
      }
    }

    return new AuthDb(dbPath, db, existed);
  } catch (e) {
    db.close();
    throw e;
  }
}

async function syncDir(dirPath: string): Promise<void> {
  const handle = await open(dirPath, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function writeAtomicFile(path: string, content: string): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await open(temp, 'wx', 0o640);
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
  await syncDir(dirname(path));
}

/** Computes milliseconds until the next 03:00 wall-clock time in the given IANA timezone. */
export function msUntilNextBackup(now: Date, timeZone: string, targetHour = 3): number {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const partsOf = (d: Date) => {
    const map: Record<string, number> = {};
    for (const p of fmt.formatToParts(d)) {
      if (p.type !== 'literal') map[p.type] = Number(p.value);
    }
    return map;
  };
  const cur = partsOf(now);
  const hour = cur.hour === 24 ? 0 : cur.hour;
  const elapsedMinutesToday = hour * 60 + cur.minute;
  const targetMinutes = targetHour * 60;
  let deltaMinutes = targetMinutes - elapsedMinutesToday;
  if (deltaMinutes <= 0) deltaMinutes += 24 * 60;
  // Estimate target UTC instant and refine once for DST transitions.
  let candidate = new Date(now.getTime() + deltaMinutes * 60_000 - cur.second * 1000 - now.getMilliseconds());
  const check = partsOf(candidate);
  const checkHour = check.hour === 24 ? 0 : check.hour;
  const diffMin = targetHour * 60 - (checkHour * 60 + check.minute);
  if (diffMin !== 0 && Math.abs(diffMin) <= 120) {
    candidate = new Date(candidate.getTime() + diffMin * 60_000);
  }
  const wait = candidate.getTime() - now.getTime();
  return Math.max(60_000, wait);
}

export interface BackupManagerOptions {
  authDb: AuthDb;
  trainingFile: string;
  readTrainingData: (path: string) => Promise<Record<string, unknown>>;
  backupDir: string;
  keep: number;
  timeZone: string;
  now?: () => Date;
}

export class BackupManager {
  private readonly options: BackupManagerOptions;
  private readonly now: () => Date;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<BackupStatus> | null = null;
  private status: BackupStatus;

  constructor(options: BackupManagerOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.status = {
      lastBackupAt: null,
      ok: true,
      error: null,
      count: 0,
      keep: options.keep,
    };
  }

  getStatus(): BackupStatus {
    return { ...this.status };
  }

  /** Scans existing valid backups on disk, updates status, and catches up if > 24 h old. */
  async init(schedule = true): Promise<BackupStatus> {
    await this.scanExisting();
    const lastMs = this.status.lastBackupAt ? Date.parse(this.status.lastBackupAt) : 0;
    const stale = !lastMs || this.now().getTime() - lastMs > 24 * 60 * 60 * 1000;
    if (stale) {
      await this.runOnce();
    }
    if (schedule) this.scheduleNext();
    return this.getStatus();
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleNext(): void {
    this.stop();
    const delay = msUntilNextBackup(this.now(), this.options.timeZone, 3);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runOnce().finally(() => this.scheduleNext());
    }, delay);
    this.timer.unref?.();
  }

  private async listSnapshots(): Promise<{ name: string; at: Date }[]> {
    let entries: string[];
    try {
      entries = await readdir(this.options.backupDir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    const snapshots: { name: string; at: Date }[] = [];
    for (const name of entries) {
      const at = parseBackupStamp(name);
      if (!at) continue;
      const full = join(this.options.backupDir, name);
      try {
        const s = await stat(full);
        if (s.isDirectory()) snapshots.push({ name, at });
      } catch {
        // Ignore vanished entries.
      }
    }
    snapshots.sort((a, b) => b.at.getTime() - a.at.getTime());
    return snapshots;
  }

  private async scanExisting(): Promise<void> {
    try {
      const snapshots = await this.listSnapshots();
      this.status = {
        ...this.status,
        lastBackupAt: snapshots[0]?.at.toISOString() ?? null,
        count: snapshots.length,
      };
    } catch {
      // Directory not readable yet; runOnce() will surface a sanitized error.
    }
  }

  /**
   * Takes a verified backup of auth.db (VACUUM INTO + PRAGMA integrity_check)
   * and trainingsdaten.json (validated + atomic write), then prunes older
   * backups beyond `keep`. Never deletes old backups when the new one fails.
   */
  runOnce(): Promise<BackupStatus> {
    if (this.running) return this.running;
    this.running = this.executeBackup().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async executeBackup(): Promise<BackupStatus> {
    const started = this.now();
    const stamp = formatBackupStamp(started);
    const finalName = `backup-${stamp}`;
    const finalDir = join(this.options.backupDir, finalName);
    const tempDir = join(this.options.backupDir, `.tmp-${finalName}-${randomBytes(4).toString('hex')}`);

    try {
      await mkdir(this.options.backupDir, { recursive: true });
      await mkdir(tempDir, { recursive: true });

      // 1. Validate and copy trainingsdaten.json first.
      const training = await this.options.readTrainingData(this.options.trainingFile);
      await writeAtomicFile(join(tempDir, 'trainingsdaten.json'), `${JSON.stringify(training, null, 2)}\n`);

      // 2. Consistent SQLite snapshot via VACUUM INTO + integrity check.
      this.options.authDb.vacuumInto(join(tempDir, 'auth.db'));

      // 3. Finalize snapshot directory (replace if same-second collision in tests).
      if (existsSync(finalDir)) {
        await rm(finalDir, { recursive: true, force: true });
      }
      await rename(tempDir, finalDir);
      await syncDir(this.options.backupDir);

      // 4. Prune old snapshots only AFTER the new backup succeeded and verified.
      const snapshots = await this.listSnapshots();
      const stale = snapshots.slice(Math.max(1, this.options.keep));
      for (const old of stale) {
        await rm(join(this.options.backupDir, old.name), { recursive: true, force: true });
      }
      const remaining = await this.listSnapshots();
      this.status = {
        lastBackupAt: remaining[0]?.at.toISOString() ?? started.toISOString(),
        ok: true,
        error: null,
        count: remaining.length,
        keep: this.options.keep,
      };
    } catch (e) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      const message = sanitizeError(e);
      console.error(`${new Date().toISOString()} ERROR backup failed: ${message}`);
      await this.scanExisting();
      this.status = {
        ...this.status,
        ok: false,
        error: message,
      };
    }
    return this.getStatus();
  }
}

function sanitizeVersionTag(version: string): string {
  return version.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 40) || 'unknown';
}

export interface EnsureVersionBackupOptions {
  authDb: AuthDb;
  currentVersion: string;
  trainingFile: string;
  readTrainingData: (path: string) => Promise<Record<string, unknown>>;
  backupDir: string;
  now?: () => Date;
}

/**
 * Ensures a verified pre-version backup (auth.db via VACUUM INTO + integrity_check
 * and validated trainingsdaten.json) is written before starting a new app version
 * against an existing database. Throws (aborting startup) if the backup fails.
 * Restarts on the same version do not create duplicate pre-version snapshots.
 */
export async function ensureVersionBackup(
  options: EnsureVersionBackupOptions,
): Promise<{ backedUp: boolean; previousVersion: string | null; dir: string | null }> {
  const previousVersion = options.authDb.getMeta('last_version');
  if (previousVersion === options.currentVersion) {
    return { backedUp: false, previousVersion, dir: null };
  }

  // Brand-new installation (auth.db did not exist yet): record version without an empty pre-upgrade backup.
  if (!options.authDb.existedBeforeOpen && previousVersion === null) {
    options.authDb.setMeta('last_version', options.currentVersion);
    return { backedUp: false, previousVersion: null, dir: null };
  }

  const now = options.now ?? (() => new Date());
  const fromTag = sanitizeVersionTag(previousVersion ?? 'unknown');
  const toTag = sanitizeVersionTag(options.currentVersion);
  const stamp = formatBackupStamp(now());
  const finalName = `pre-version-${fromTag}-to-${toTag}-${stamp}`;
  const finalDir = join(options.backupDir, finalName);
  const tempDir = join(options.backupDir, `.tmp-${finalName}-${randomBytes(4).toString('hex')}`);

  try {
    await mkdir(options.backupDir, { recursive: true });
    await mkdir(tempDir, { recursive: true });

    const training = await options.readTrainingData(options.trainingFile);
    await writeAtomicFile(join(tempDir, 'trainingsdaten.json'), `${JSON.stringify(training, null, 2)}\n`);
    options.authDb.vacuumInto(join(tempDir, 'auth.db'));

    if (existsSync(finalDir)) {
      await rm(finalDir, { recursive: true, force: true });
    }
    await rename(tempDir, finalDir);
    await syncDir(options.backupDir);
  } catch (e) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw e;
  }

  options.authDb.setMeta('last_version', options.currentVersion);
  return { backedUp: true, previousVersion, dir: finalDir };
}

function sanitizeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'backup failed';
  // Never expose filesystem paths in API status.
  return raw.replace(/\/[^\s,:'")]+/g, '<path>').slice(0, 140);
}
