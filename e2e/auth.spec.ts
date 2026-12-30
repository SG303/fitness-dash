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

async function openReady(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^Training [A-Z] (starten|fortsetzen)$/ })).toBeVisible();
}

async function signInViaMore(page: Page, password = PASS_2) {
  await page.goto('/#mehr');
  await expect(page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible();
  await page.getByLabel('Benutzername').fill(USER);
  await page.getByLabel('Passwort', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByText(`Angemeldet als ${USER}.`)).toBeVisible();
}

test('sets up account with setup-code, shows backup status, changes password, and logs out/in', async ({ page }) => {
  await openReady(page);
  await page.getByRole('navigation', { name: 'Navigation' }).getByRole('link', { name: 'Mehr' }).click();
  await expect(page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sicherungen' })).toBeVisible();
  await expect(page.getByText(/Letzte Sicherung:/)).toBeVisible();

  const codeFile = join(STATE_DIR, 'setup-code');
  expect(existsSync(codeFile)).toBe(true);
  const code = readFileSync(codeFile, 'utf8').trim();

  await page.getByLabel('Einmalcode').fill(code);
  await page.getByLabel('Benutzername').fill(USER);
  await page.getByLabel('Passwort', { exact: true }).fill(PASS_1);
  await page.getByLabel('Passwort wiederholen').fill(PASS_1);
  await page.getByRole('button', { name: 'Konto einrichten' }).click();

  await expect(page.getByText(`Angemeldet als ${USER}.`)).toBeVisible();
  expect(existsSync(codeFile)).toBe(false);

  // Change password.
  await page.getByRole('button', { name: 'Passwort ändern' }).click();
  await page.getByLabel('Aktuelles Passwort').fill(PASS_1);
  await page.getByLabel('Neues Passwort', { exact: true }).fill(PASS_2);
  await page.getByLabel('Neues Passwort wiederholen').fill(PASS_2);
  await page.getByRole('button', { name: 'Passwort ändern' }).click();
  await expect(page.getByText(/Passwort geändert/)).toBeVisible();

  // Logout and sign back in with the new password.
  await page.getByRole('button', { name: 'Abmelden', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Anmelden' })).toBeVisible();
  await page.getByLabel('Benutzername').fill(USER);
  await page.getByLabel('Passwort', { exact: true }).fill(PASS_2);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByText(`Angemeldet als ${USER}.`)).toBeVisible();
});

test('handles first and second 401 mid-workout without modal or data loss, and syncs once on re-login', async ({ page }) => {
  await signInViaMore(page);
  await openReady(page);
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
  await signInViaMore(page);
  await openReady(page);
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
  await signInViaMore(page);
  await openReady(page);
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
