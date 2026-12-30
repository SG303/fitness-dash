import { copyFile, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE, ensureSetupCode } from './auth.ts';
import { BackupManager, MIGRATIONS, ensureVersionBackup, openAuthDb, verifySqliteIntegrity } from './db.ts';
import { runResetPassword } from './reset-password.ts';
import { createHandler, readData, type Options } from './server.ts';

const ORIGIN = 'https://fitness.example.com';
const PASS_1 = 'strong-password-1234';
const PASS_2 = 'another-strong-pass-5678';

let dir: string;
let file: string;
let weightFile: string;
let server: Server | null = null;
let handler: ReturnType<typeof createHandler> | null = null;
let base = '';
let clock = new Date('2026-12-01T18:00:00.000Z');

async function start(options: Partial<Options> = {}) {
  handler = createHandler({
    file,
    dataDir: dir,
    weightFile,
    version: '1.6.0',
    origin: ORIGIN,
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

async function setupAccount(username = 'archer', password = PASS_1, originHeader = ORIGIN) {
  await ensureSetupCode(dir, handler!.authDb, () => {});
  const code = (await readFile(join(dir, 'setup-code'), 'utf8')).trim();
  const res = await fetch(`${base}/api/v1/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: originHeader },
    body: JSON.stringify({ code, username, password }),
  });
  return { res, code, cookie: cookieFrom(res) };
}

async function loginAs(username = 'archer', password = PASS_1, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers },
    body: JSON.stringify({ username, password }),
  });
  return { res, cookie: cookieFrom(res) };
}

beforeEach(async () => {
  clock = new Date('2026-12-01T18:00:00.000Z');
  dir = await mkdtemp(join(tmpdir(), 'fitness-auth-'));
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

describe('auth wall, setup, rate limit, cookies and races', () => {
  it('closes all data, write, backup, account and internal check routes when AUTH_REQUIRED=true', async () => {
    await start({ authRequired: true });

    // Open routes stay accessible.
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    const session = await fetch(`${base}/api/v1/auth/session`);
    expect(session.status).toBe(200);
    expect(await session.json()).toEqual({
      authenticated: false,
      authRequired: true,
      setupRequired: true,
      username: null,
    });

    // Protected routes answer 401 without a session.
    expect((await fetch(`${base}/data/trainingsdaten.json`)).status).toBe(401);
    expect((await fetch(`${base}/data/gewichtsdaten.json`)).status).toBe(401);
    expect((await fetch(`${base}/api/v1/backup/status`)).status).toBe(401);
    expect((await fetch(`${base}/api/internal/auth-check`)).status).toBe(401);
    expect(
      (
        await fetch(`${base}/api/records`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
          body: JSON.stringify({ base_revision: 0, records: [] }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetch(`${base}/api/v1/records`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
          body: JSON.stringify({ base_revision: 0, records: [] }),
        })
      ).status,
    ).toBe(401);
    expect((await fetch(`${base}/api/v1/auth/logout`, { method: 'POST', headers: { Origin: ORIGIN } })).status).toBe(401);
    expect(
      (
        await fetch(`${base}/api/v1/auth/password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
          body: JSON.stringify({ currentPassword: PASS_1, newPassword: PASS_2 }),
        })
      ).status,
    ).toBe(401);
    expect((await fetch(`${base}/api/v1/auth/sessions/others`, { method: 'DELETE', headers: { Origin: ORIGIN } })).status).toBe(401);
  });

  it('keeps data, backup and internal check open when AUTH_REQUIRED=false (1.4.0 default)', async () => {
    await start({ authRequired: false });
    expect((await fetch(`${base}/data/trainingsdaten.json`)).status).toBe(200);
    expect((await fetch(`${base}/data/gewichtsdaten.json`)).status).toBe(200);
    expect((await fetch(`${base}/api/v1/backup/status`)).status).toBe(200);
    expect((await fetch(`${base}/api/internal/auth-check`)).status).toBe(200);
    // Internal auth-check still rejects Bearer headers (browser session only).
    expect((await fetch(`${base}/api/internal/auth-check`, { headers: { Authorization: 'Bearer fdash_test' } })).status).toBe(401);
  });

  it('creates setup-code with mode 0600, logs only the path, and allows exactly one setup under parallel race', async () => {
    await start();
    const logs: string[] = [];
    const codePath = await ensureSetupCode(dir, handler!.authDb, (line) => logs.push(line));
    expect(codePath).toBe(join(dir, 'setup-code'));
    const code = (await readFile(codePath!, 'utf8')).trim();
    expect(code.length).toBeGreaterThanOrEqual(20);
    expect((await stat(codePath!)).mode & 0o777).toBe(0o600);
    expect(logs.join('\n')).toContain(codePath);
    expect(logs.join('\n')).not.toContain(code);

    // Wrong code is refused.
    const wrong = await fetch(`${base}/api/v1/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({ code: 'wrong-code', username: 'archer', password: PASS_1 }),
    });
    expect(wrong.status).toBe(403);

    // Two concurrent valid setup requests: strictly one wins (201), the other gets 409.
    const [a, b] = await Promise.all([
      fetch(`${base}/api/v1/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({ code, username: 'archer', password: PASS_1 }),
      }),
      fetch(`${base}/api/v1/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({ code, username: 'second', password: PASS_2 }),
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(handler!.authDb.countUsers()).toBe(1);
    // Setup code file was deleted immediately.
    expect((await readdir(dir)).includes('setup-code')).toBe(false);
  });

  it('rate-limits after 5 failed attempts per IP and per username, including parallel bursts, and unlocks after 60 s', async () => {
    let ip = '192.0.2.10';
    await start({ clientIp: () => ip });
    await setupAccount();

    // Parallel burst of 8 wrong logins: count happens BEFORE scrypt, so strictly 5 get 401 and 3 get 429.
    const burst = await Promise.all(
      Array.from({ length: 8 }, () => loginAs('archer', 'wrong-password-xxx').then((r) => r.res.status)),
    );
    expect(burst.filter((s) => s === 401)).toHaveLength(5);
    expect(burst.filter((s) => s === 429)).toHaveLength(3);

    // Same username from a different IP is ALSO locked (per-username bucket).
    ip = '192.0.2.11';
    const byName = await loginAs('archer', PASS_1);
    expect(byName.res.status).toBe(429);
    expect(Number(byName.res.headers.get('retry-after'))).toBeGreaterThan(0);

    // Different username from the first IP is ALSO locked (per-IP bucket).
    ip = '192.0.2.10';
    const byIp = await loginAs('other', PASS_1);
    expect(byIp.res.status).toBe(429);

    // After 60 s the lockout expires and valid login succeeds.
    clock = new Date(clock.getTime() + 61_000);
    const ok = await loginAs('archer', PASS_1);
    expect(ok.res.status).toBe(200);
    expect(ok.cookie).toContain(`${SESSION_COOKIE}=`);
  });

  it('refuses missing, null or mismatched Origin on all mutating routes', async () => {
    await start();
    const { cookie } = await setupAccount();
    const badOrigins: Record<string, string>[] = [
      {},
      { Origin: 'null' },
      { Origin: 'https://evil.example.com' },
      { Origin: ORIGIN, 'Sec-Fetch-Site': 'cross-site' },
    ];
    for (const headers of badOrigins) {
      expect(
        (
          await fetch(`${base}/api/v1/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify({ username: 'archer', password: PASS_1 }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${base}/api/v1/auth/logout`, {
            method: 'POST',
            headers: { Cookie: cookie, ...headers },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${base}/api/v1/auth/sessions/others`, {
            method: 'DELETE',
            headers: { Cookie: cookie, ...headers },
          })
        ).status,
      ).toBe(403);
    }
  });

  it('sets HttpOnly SameSite=Lax cookie without Secure on direct HTTP and with Secure behind HTTPS', async () => {
    await start();
    // Direct HTTP (Origin host matches Host header: 127.0.0.1:<port>).
    const { res: httpSetup, cookie: httpCookie } = await setupAccount('archer', PASS_1, base);
    expect(httpSetup.status).toBe(201);
    const httpSetCookie = httpSetup.headers.get('set-cookie') ?? '';
    expect(httpSetCookie).toContain('HttpOnly');
    expect(httpSetCookie).toContain('SameSite=Lax');
    expect(httpSetCookie).not.toContain('Secure');
    expect((await fetch(`${base}/data/trainingsdaten.json`, { headers: { Cookie: httpCookie } })).status).toBe(200);

    // HTTPS proxy (Origin uses https://).
    const { res: httpsLogin, cookie: httpsCookie } = await loginAs('archer', PASS_1);
    expect(httpsLogin.status).toBe(200);
    const httpsSetCookie = httpsLogin.headers.get('set-cookie') ?? '';
    expect(httpsSetCookie).toContain('HttpOnly');
    expect(httpsSetCookie).toContain('SameSite=Lax');
    expect(httpsSetCookie).toContain('Secure');
    expect((await fetch(`${base}/api/internal/auth-check`, { headers: { Cookie: httpsCookie } })).status).toBe(200);
  });

  it('ends other sessions on password change, revoke-others and reset CLI, and rejects login racing a password change', async () => {
    let hook: (() => Promise<void> | void) | null = null;
    await start({
      onAfterVerifyPassword: async () => {
        if (hook) {
          const fn = hook;
          hook = null;
          await fn();
        }
      },
    });
    const { cookie: s1 } = await setupAccount();
    const { cookie: s2 } = await loginAs();
    const { cookie: s3 } = await loginAs();

    // Change password from s1 -> s1 stays valid, s2 and s3 are revoked.
    const pwRes = await fetch(`${base}/api/v1/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN, Cookie: s1 },
      body: JSON.stringify({ currentPassword: PASS_1, newPassword: PASS_2 }),
    });
    expect(pwRes.status).toBe(200);
    expect((await fetch(`${base}/data/trainingsdaten.json`, { headers: { Cookie: s1 } })).status).toBe(200);
    expect((await fetch(`${base}/data/trainingsdaten.json`, { headers: { Cookie: s2 } })).status).toBe(401);
    expect((await fetch(`${base}/data/trainingsdaten.json`, { headers: { Cookie: s3 } })).status).toBe(401);

    // Login racing a concurrent password reset: BEGIN IMMEDIATE hash re-check rejects the stale login.
    hook = async () => {
      await runResetPassword({
        dataDir: dir,
        backupDir: join(dir, 'backups'),
        username: 'archer',
        newPassword: 'reset-during-login-9999',
      });
    };
    const raced = await loginAs('archer', PASS_2);
    expect(raced.res.status).toBe(401);
    expect(raced.cookie).toBe('');

    // Reset CLI also revoked s1.
    expect((await fetch(`${base}/data/trainingsdaten.json`, { headers: { Cookie: s1 } })).status).toBe(401);

    // New password works, and logout sends Clear-Site-Data and invalidates session.
    const { cookie: s4 } = await loginAs('archer', 'reset-during-login-9999');
    expect(s4).toContain(`${SESSION_COOKIE}=`);
    const out = await fetch(`${base}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: s4 },
    });
    expect(out.status).toBe(200);
    expect(out.headers.get('clear-site-data')).toBe('"cache"');
    expect((await fetch(`${base}/data/trainingsdaten.json`, { headers: { Cookie: s4 } })).status).toBe(401);
  });

  it('slides session expiry on daily use and expires sessions after 90 days of inactivity', async () => {
    await start();
    const { cookie } = await setupAccount();

    // Active use on day 50 extends expiry by another 90 days.
    clock = new Date(clock.getTime() + 50 * 86_400_000);
    expect((await fetch(`${base}/data/trainingsdaten.json`, { headers: { Cookie: cookie } })).status).toBe(200);

    // Still valid 60 days later (day 110 total, 60 since last use).
    clock = new Date(clock.getTime() + 60 * 86_400_000);
    expect((await fetch(`${base}/data/trainingsdaten.json`, { headers: { Cookie: cookie } })).status).toBe(200);

    // 91 days of inactivity expires the session.
    clock = new Date(clock.getTime() + 91 * 86_400_000);
    expect((await fetch(`${base}/data/trainingsdaten.json`, { headers: { Cookie: cookie } })).status).toBe(401);
  });
});

describe('auth.db migrations, pre-migration backup, pre-version backup and daily backups', () => {
  it('backs up auth.db before pending v1 -> v2 migration and aborts startup if backup fails', async () => {
    const dbPath = join(dir, 'auth.db');
    const backupDir = join(dir, 'backups');

    // Create a v1 database (as in 1.5.0).
    const v1 = openAuthDb(dbPath, { backupDir, migrations: MIGRATIONS.slice(0, 1), now: () => clock });
    v1.close();

    // Attempt v1 -> v2 migration with an unwritable backupDir (a regular file): must abort!
    const blocker = join(dir, 'not-a-dir');
    await writeFile(blocker, 'block');
    expect(() => openAuthDb(dbPath, { backupDir: blocker, migrations: MIGRATIONS, now: () => clock })).toThrow();

    // Now migrate with valid backupDir: creates integrity-checked pre-migration backup and applies v2 (app_meta).
    const v2 = openAuthDb(dbPath, { backupDir, migrations: MIGRATIONS, now: () => clock });
    v2.ping();
    expect(v2.existedBeforeOpen).toBe(true);
    expect(v2.getMeta('last_version')).toBeNull();
    v2.close();
    const backupFiles = await readdir(backupDir);
    const pre = backupFiles.find((f) => f.startsWith('pre-migration-v1-to-v2-'));
    expect(pre).toBeDefined();
    expect(verifySqliteIntegrity(join(backupDir, pre!))).toBe(true);
  });

  it('creates a verified pre-version backup on version change, skips same-version restarts, and aborts on failure', async () => {
    const dbPath = join(dir, 'auth.db');
    const backupDir = join(dir, 'backups');

    // 1. Fresh DB on 1.5.0: records last_version without creating a pre-version snapshot.
    const fresh = openAuthDb(dbPath, { backupDir, now: () => clock });
    const firstRun = await ensureVersionBackup({
      authDb: fresh,
      currentVersion: '1.5.0',
      trainingFile: file,
      readTrainingData: readData,
      backupDir,
      now: () => clock,
    });
    expect(firstRun.backedUp).toBe(false);
    expect(fresh.getMeta('last_version')).toBe('1.5.0');
    fresh.close();

    // 2. Upgrade 1.5.0 -> 1.6.0 with unwritable backupDir: MUST fail and leave last_version at 1.5.0!
    const blocker = join(dir, 'not-a-dir');
    await writeFile(blocker, 'block');
    const failing = openAuthDb(dbPath, { backupDir, now: () => clock });
    await expect(
      ensureVersionBackup({
        authDb: failing,
        currentVersion: '1.6.0',
        trainingFile: file,
        readTrainingData: readData,
        backupDir: blocker,
        now: () => clock,
      }),
    ).rejects.toThrow();
    expect(failing.getMeta('last_version')).toBe('1.5.0');
    failing.close();

    // 3. Upgrade 1.5.0 -> 1.6.0 with valid backupDir: writes verified pre-version backup and updates last_version.
    const upgraded = openAuthDb(dbPath, { backupDir, now: () => clock });
    const upRes = await ensureVersionBackup({
      authDb: upgraded,
      currentVersion: '1.6.0',
      trainingFile: file,
      readTrainingData: readData,
      backupDir,
      now: () => clock,
    });
    expect(upRes.backedUp).toBe(true);
    expect(upRes.previousVersion).toBe('1.5.0');
    expect(upRes.dir).toBeTruthy();
    expect(verifySqliteIntegrity(join(upRes.dir!, 'auth.db'))).toBe(true);
    expect(JSON.parse(await readFile(join(upRes.dir!, 'trainingsdaten.json'), 'utf8')).schema_version).toBe(1);
    expect(upgraded.getMeta('last_version')).toBe('1.6.0');
    upgraded.close();

    // 4. Normal restart on the same version (1.6.0): must NOT create another pre-version backup.
    const preCountBefore = (await readdir(backupDir)).filter((f) => f.startsWith('pre-version-')).length;
    const restarted = openAuthDb(dbPath, { backupDir, now: () => clock });
    const sameRes = await ensureVersionBackup({
      authDb: restarted,
      currentVersion: '1.6.0',
      trainingFile: file,
      readTrainingData: readData,
      backupDir,
      now: () => clock,
    });
    expect(sameRes.backedUp).toBe(false);
    expect((await readdir(backupDir)).filter((f) => f.startsWith('pre-version-'))).toHaveLength(preCountBefore);
    restarted.close();
  });

  it('creates verified daily backups, prunes beyond keep, and never deletes old backups on failure', async () => {
    const dbPath = join(dir, 'auth.db');
    const backupDir = join(dir, 'backups');
    const authDb = openAuthDb(dbPath, { backupDir, now: () => clock });
    try {
      const mgr = new BackupManager({
        authDb,
        trainingFile: file,
        readTrainingData: readData,
        backupDir,
        keep: 2,
        timeZone: 'Europe/Zurich',
        now: () => clock,
      });

      // Run 3 backups across 3 days -> keeps only the 2 newest, both verified.
      for (let i = 0; i < 3; i += 1) {
        clock = new Date(Date.parse('2026-12-01T03:00:00.000Z') + i * 86_400_000);
        const st = await mgr.runOnce();
        expect(st.ok).toBe(true);
      }
      const snaps = (await readdir(backupDir)).filter((n) => n.startsWith('backup-')).sort();
      expect(snaps).toHaveLength(2);
      const newestDir = join(backupDir, snaps[1]);
      expect(verifySqliteIntegrity(join(newestDir, 'auth.db'))).toBe(true);
      expect(JSON.parse(await readFile(join(newestDir, 'trainingsdaten.json'), 'utf8')).schema_version).toBe(1);

      // Break trainingsdaten.json and run backup: must report ok=false without deleting existing snapshots!
      await writeFile(file, '{broken');
      clock = new Date('2026-12-04T03:00:00.000Z');
      const failed = await mgr.runOnce();
      expect(failed.ok).toBe(false);
      expect(failed.error).toBeTruthy();
      expect(failed.error).not.toContain(dir);
      expect(failed.count).toBe(2);
      expect((await readdir(backupDir)).filter((n) => n.startsWith('backup-'))).toHaveLength(2);
    } finally {
      authDb.close();
    }
  });
});
