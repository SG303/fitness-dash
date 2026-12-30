/**
 * Reactive authentication and backup status state for the browser UI.
 *
 * Key invariant for gym safety: background requests (refresh, loadWeight,
 * background sync) call markExpired(false), which sets `auth.expired = true`
 * without ever popping up an unexpected modal over an active workout.
 * Only explicit user action (clicking "Anmelden") or navigation when locked
 * opens the quiet sign-in prompt.
 */

export interface SessionInfo {
  authenticated: boolean;
  authRequired: boolean;
  setupRequired: boolean;
  username: string | null;
}

export interface BackupStatus {
  lastBackupAt: string | null;
  ok: boolean;
  error: string | null;
  count: number;
  keep: number;
}

export class AuthApiError extends Error {
  status: number;
  code: string;
  retryAfterSec: number | null;
  constructor(status: number, code: string, retryAfterSec: number | null = null) {
    super(code);
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

const TIMEOUT_MS = 10_000;

class AuthStore {
  loaded = $state(false);
  authenticated = $state(false);
  authRequired = $state(false);
  setupRequired = $state(false);
  username = $state<string | null>(null);
  /** True after any request received 401; reset to false on every successful sign-in/setup. */
  expired = $state(false);
  /** True when the quiet sign-in sheet is explicitly open on top of the current view. */
  promptOpen = $state(false);
  backup = $state<BackupStatus | null>(null);
}

export const auth = new AuthStore();

async function parseError(res: Response): Promise<AuthApiError> {
  const retryHeader = res.headers.get('retry-after');
  const retryAfterSec = retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) : null;
  try {
    const body = (await res.json()) as { code?: string; error?: string };
    return new AuthApiError(res.status, body.code || body.error || `http_${res.status}`, retryAfterSec);
  } catch {
    return new AuthApiError(res.status, `http_${res.status}`, retryAfterSec);
  }
}

export async function fetchSession(): Promise<SessionInfo | null> {
  try {
    const res = await fetch('/api/v1/auth/session', {
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const info = (await res.json()) as SessionInfo;
    auth.loaded = true;
    auth.authenticated = Boolean(info.authenticated);
    auth.authRequired = Boolean(info.authRequired);
    auth.setupRequired = Boolean(info.setupRequired);
    auth.username = info.username ?? null;
    if (auth.authenticated) {
      auth.expired = false;
    }
    return info;
  } catch {
    // Offline: keep last known auth state without discarding local data.
    return null;
  }
}

export async function fetchBackupStatus(): Promise<BackupStatus | null> {
  try {
    const res = await fetch('/api/v1/backup/status', {
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 401) {
      markExpired(false);
      return null;
    }
    if (!res.ok) return null;
    const status = (await res.json()) as BackupStatus;
    auth.backup = status;
    return status;
  } catch {
    return null;
  }
}

/**
 * Records that the server answered 401. Never opens an overlay unless
 * `interactive` is true (background sync/refresh always pass false).
 */
export function markExpired(interactive: boolean): void {
  auth.authenticated = false;
  auth.username = null;
  auth.expired = true;
  if (interactive) auth.promptOpen = true;
}

export function openPrompt(): void {
  auth.promptOpen = true;
}

export function closePrompt(): void {
  auth.promptOpen = false;
}

export async function setupAccount(code: string, username: string, password: string): Promise<string> {
  const res = await fetch('/api/v1/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, username, password }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw await parseError(res);
  const body = (await res.json()) as { username: string };
  auth.loaded = true;
  auth.authenticated = true;
  auth.setupRequired = false;
  auth.username = body.username;
  auth.expired = false;
  auth.promptOpen = false;
  return body.username;
}

export async function login(username: string, password: string): Promise<string> {
  const res = await fetch('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw await parseError(res);
  const body = (await res.json()) as { username: string };
  auth.loaded = true;
  auth.authenticated = true;
  auth.setupRequired = false;
  auth.username = body.username;
  // Reset expired cleanly so a subsequent second expiry is detected reliably.
  auth.expired = false;
  auth.promptOpen = false;
  return body.username;
}

export async function logout(): Promise<void> {
  const res = await fetch('/api/v1/auth/logout', {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok && res.status !== 401) throw await parseError(res);
  auth.authenticated = false;
  auth.username = null;
  auth.expired = false;
  auth.promptOpen = false;
  auth.backup = null;
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const res = await fetch('/api/v1/auth/password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword, newPassword }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 401) {
    const err = await parseError(res);
    if (err.code === 'unauthorized') markExpired(false);
    throw err;
  }
  if (!res.ok) throw await parseError(res);
}

export async function revokeOtherSessions(): Promise<number> {
  const res = await fetch('/api/v1/auth/sessions/others', {
    method: 'DELETE',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 401) {
    markExpired(false);
    throw await parseError(res);
  }
  if (!res.ok) throw await parseError(res);
  const body = (await res.json()) as { revoked?: number };
  return Number(body.revoked ?? 0);
}
