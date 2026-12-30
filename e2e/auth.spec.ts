import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const STATE_DIR = process.env.E2E_TEMP_DIR || join(tmpdir(), 'fitness-dash-e2e-state');
const USER = 'archer';
const PASS_1 = 'gym-secret-pass-1';
const PASS_2 = 'gym-secret-pass-2';

interface DataFile {
  sessions: Record<string, { status: string; plan: string }>;
  performance_entries: { entry_id: string; session_id: string }[];
}

const serverFile = async (page: Page): Promise<DataFile> => (await page.request.get('/data/trainingsdaten.json')).json();

async function signIn(page: Page, password = PASS_2) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Anmelden' })).toBeVisible();
  await page.getByLabel('Benutzername').fill(USER);
  await page.getByLabel('Passwort', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('button', { name: /^Training [A-Z] (starten|fortsetzen)$/ })).toBeVisible();
}

test('sets up account on lock screen with setup-code, shows backup status, changes password, and logs out/in', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Konto einrichten' })).toBeVisible();

  const codeFile = join(STATE_DIR, 'setup-code');
  expect(existsSync(codeFile)).toBe(true);
  const code = readFileSync(codeFile, 'utf8').trim();

  await page.getByLabel('Einmalcode').fill(code);
  await page.getByLabel('Benutzername').fill(USER);
  await page.getByLabel('Passwort', { exact: true }).fill(PASS_1);
  await page.getByLabel('Passwort wiederholen').fill(PASS_1);
  await page.getByRole('button', { name: 'Konto einrichten' }).click();

  await expect(page.getByRole('button', { name: /^Training [A-Z] (starten|fortsetzen)$/ })).toBeVisible();
  expect(existsSync(codeFile)).toBe(false);

  await page.getByRole('navigation', { name: 'Navigation' }).getByRole('link', { name: 'Mehr' }).click();
  await expect(page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible();
  await expect(page.getByText(`Angemeldet als ${USER}.`)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sicherungen' })).toBeVisible();
  await expect(page.getByText(/Letzte Sicherung:/)).toBeVisible();

  // Change password.
  await page.getByRole('button', { name: 'Passwort ändern' }).click();
  await page.getByLabel('Aktuelles Passwort').fill(PASS_1);
  await page.getByLabel('Neues Passwort', { exact: true }).fill(PASS_2);
  await page.getByLabel('Neues Passwort wiederholen').fill(PASS_2);
  await page.getByRole('button', { name: 'Passwort ändern' }).click();
  await expect(page.getByText(/Passwort geändert/)).toBeVisible();

  // Logout -> returns to locked Login screen, then sign back in with the new password.
  await page.getByRole('button', { name: 'Abmelden', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Anmelden' })).toBeVisible();
  await page.getByLabel('Benutzername').fill(USER);
  await page.getByLabel('Passwort', { exact: true }).fill(PASS_2);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('button', { name: /^Training [A-Z] (starten|fortsetzen)$/ })).toBeVisible();
});

test('handles first and second 401 mid-workout without modal or data loss, and syncs once on re-login', async ({ page }) => {
  await signIn(page);
  const before = new Set(Object.keys((await serverFile(page)).sessions));

  await page.getByRole('button', { name: /^Training [A-Z] starten$/ }).click();
  await expect(page).toHaveURL(/#training$/);

  let sessionId = '';
  await expect(async () => {
    sessionId = Object.keys((await serverFile(page)).sessions).find((id) => !before.has(id)) ?? '';
    expect(sessionId).not.toBe('');
  }).toPass();

  const exercises = page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) });
  await exercises.nth(0).getByRole('button', { name: 'Erledigt' }).click();
  await expect(async () => {
    expect((await serverFile(page)).performance_entries.filter((e) => e.session_id === sessionId)).toHaveLength(1);
  }).toPass();

  // --- First 401 expiry during active workout ---
  let force401 = true;
  await page.route('**/api/records', async (route) => {
    if (force401) {
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'unauthorized' }) });
    } else {
      await route.continue();
    }
  });

  await exercises.nth(1).getByRole('button', { name: 'Erledigt' }).click();
  // Must NOT pop a modal dialog automatically; must show calm inline bar.
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText(/Anmeldung abgelaufen · 1 Eintrag wartet sicher auf dem Gerät/)).toBeVisible();

  // User keeps logging locally while expired.
  await exercises.nth(2).getByRole('button', { name: 'Erledigt' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText(/Anmeldung abgelaufen · 2 Einträge warten sicher auf dem Gerät/)).toBeVisible();

  // User taps inline "Anmelden" -> quiet sheet opens -> re-login syncs waiting outbox once.
  await page.getByRole('button', { name: 'Anmelden' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  force401 = false;
  await dialog.getByLabel('Benutzername').fill(USER);
  await dialog.getByLabel('Passwort').fill(PASS_2);
  await dialog.getByRole('button', { name: 'Anmelden' }).click();
  await expect(dialog).toBeHidden();

  await expect(async () => {
    const entries = (await serverFile(page)).performance_entries.filter((e) => e.session_id === sessionId);
    expect(entries).toHaveLength(3);
    expect(new Set(entries.map((e) => e.entry_id)).size).toBe(3);
  }).toPass();

  // --- Second 401 expiry after re-login ---
  force401 = true;
  await exercises.nth(3).getByRole('button', { name: 'Erledigt' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText(/Anmeldung abgelaufen · 1 Eintrag wartet sicher auf dem Gerät/)).toBeVisible();

  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(dialog).toBeVisible();
  force401 = false;
  await dialog.getByLabel('Benutzername').fill(USER);
  await dialog.getByLabel('Passwort').fill(PASS_2);
  await dialog.getByRole('button', { name: 'Anmelden' }).click();
  await expect(dialog).toBeHidden();

  await expect(async () => {
    const entries = (await serverFile(page)).performance_entries.filter((e) => e.session_id === sessionId);
    expect(entries).toHaveLength(4);
    expect(new Set(entries.map((e) => e.entry_id)).size).toBe(4);
  }).toPass();

  // End workout cleanly.
  await page.getByRole('button', { name: 'Training beenden' }).click();
  await page.getByRole('button', { name: 'Training beenden' }).click();
  await expect(page).not.toHaveURL(/#training/);
});

test('keeps unsaved PlanEditor input when session expires and user signs in', async ({ page }) => {
  await signIn(page);
  await page.getByRole('navigation', { name: 'Navigation' }).getByRole('link', { name: 'Pläne' }).click();
  await expect(page).toHaveURL(/#plaene$/);

  const firstInput = page.locator('input[id^="name-"]').first();
  await firstInput.fill('Unsaved Custom Press');
  await firstInput.dispatchEvent('change');

  // Trigger 401 on background refresh without unmounting PlanEditor.
  let blockData = true;
  await page.route('**/data/trainingsdaten.json', async (route) => {
    if (blockData) {
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'unauthorized' }) });
    } else {
      await route.continue();
    }
  });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText(/Anmeldung abgelaufen/)).toBeVisible();
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.getByRole('button', { name: 'Anmelden' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  blockData = false;
  await dialog.getByLabel('Benutzername').fill(USER);
  await dialog.getByLabel('Passwort').fill(PASS_2);
  await dialog.getByRole('button', { name: 'Anmelden' }).click();
  await expect(dialog).toBeHidden();

  // Unsaved edit is still intact!
  await expect(firstInput).toHaveValue('Unsaved Custom Press');
});

test('warns before logout when unsent records or draft exist and clears local caches on confirm', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: /^Training [A-Z] starten$/ }).click();
  await expect(page).toHaveURL(/#training$/);

  // Block /api/records so the logged exercise stays unsent in the outbox.
  await page.route('**/api/records', (route) => route.abort('failed'));
  const exercises = page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) });
  await exercises.nth(0).getByRole('button', { name: 'Erledigt' }).click();

  await page.goto('/#mehr');
  await expect(page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible();
  await page.getByRole('button', { name: 'Abmelden', exact: true }).click();

  await expect(page.getByText('Ungesendete Daten auf diesem Gerät')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Exportieren' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Trotzdem abmelden' })).toBeVisible();

  await page.getByRole('button', { name: 'Trotzdem abmelden' }).click();
  await expect(page.getByRole('button', { name: 'Anmelden' })).toBeVisible();

  const cleared = await page.evaluate(async () => {
    const lsWeight = localStorage.getItem('fitness-dash:weight');
    const lsData = localStorage.getItem('fitness-dash:data');
    const req = indexedDB.open('fitness-dash', 1);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(['state', 'outbox'], 'readonly');
    const get = <T>(r: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    const [draft, outbox] = await Promise.all([
      get(tx.objectStore('state').get('draft')),
      get(tx.objectStore('outbox').getAll()),
    ]);
    db.close();
    return { lsWeight, lsData, draft: draft ?? null, outboxLen: outbox.length };
  });
  expect(cleared).toEqual({ lsWeight: null, lsData: null, draft: null, outboxLen: 0 });
});

test('creates a read-only API key in settings, queries /api/v1/, shows last used, and revokes immediately', async ({ page }) => {
  await signIn(page);
  await page.getByRole('navigation', { name: 'Navigation' }).getByRole('link', { name: 'Mehr' }).click();
  await expect(page.getByRole('heading', { name: 'API-Schlüssel' })).toBeVisible();

  await page.getByLabel('Name für neuen Schlüssel').fill('hermes-fitness');
  await page.getByRole('button', { name: 'Schlüssel erstellen' }).click();

  // Key is shown once with fdash_ prefix and survives DE -> EN -> DE language toggle.
  const tokenEl = page.locator('code.key-token');
  await expect(tokenEl).toBeVisible();
  const token = (await tokenEl.textContent())?.trim() ?? '';
  expect(token.startsWith('fdash_')).toBe(true);

  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { name: 'API keys' })).toBeVisible();
  await expect(tokenEl).toHaveText(token);
  await page.getByRole('button', { name: 'Deutsch' }).click();
  await expect(tokenEl).toHaveText(token);

  // Use the key against /api/v1/summary, /api/v1/training and verify write is forbidden (403).
  const sumRes = await page.request.get('/api/v1/summary', { headers: { Authorization: `Bearer ${token}` } });
  expect(sumRes.status()).toBe(200);
  const summary = await sumRes.json();
  expect(typeof summary.weekStreak).toBe('number');

  const trainRes = await page.request.get('/api/v1/training', { headers: { Authorization: `Bearer ${token}` } });
  expect(trainRes.status()).toBe(200);
  expect((await trainRes.json()).schema_version).toBe(1);

  const writeRes = await page.request.post('/api/v1/records', {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    data: { base_revision: 0, records: [] },
  });
  expect(writeRes.status()).toBe(403);

  // Reload #mehr: one-time plaintext is gone, list shows "Zuletzt benutzt:".
  await page.reload();
  await expect(page.locator('code.key-token')).toBeHidden();
  const row = page.locator('.key-row').filter({ hasText: 'hermes-fitness' });
  await expect(row).toBeVisible();
  await expect(row.getByText(/Zuletzt benutzt:/)).toBeVisible();

  // Revoke -> disappears from list and immediately returns 401.
  await row.getByRole('button', { name: 'Widerrufen' }).click();
  await expect(row).toBeHidden();
  const afterRevoke = await page.request.get('/api/v1/summary', { headers: { Authorization: `Bearer ${token}` } });
  expect(afterRevoke.status()).toBe(401);
});
