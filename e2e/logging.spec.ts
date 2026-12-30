import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const STATE_DIR = process.env.E2E_TEMP_DIR || join(tmpdir(), 'fitness-dash-e2e-state');
const ORIGIN = 'http://127.0.0.1:4173';
const USER = 'archer';
const PASSWORDS = ['gym-secret-pass-2', 'gym-secret-pass-1'];

interface File {
  revision?: number;
  sessions: Record<string, { status: string; ended_at?: string | null; plan: string }>;
  performance_entries: { entry_id: string; session_id: string; entry_type: string }[];
  plans?: Record<string, { exercises: { exercise_id: string }[] }>;
}

const server = async (page: Page): Promise<File> => (await page.request.get('/data/trainingsdaten.json')).json();

async function ensureSignedIn(page: Page) {
  const session = await (await page.request.get('/api/v1/auth/session')).json();
  if (session.authenticated || !session.authRequired) return;
  if (session.setupRequired) {
    const codeFile = join(STATE_DIR, 'setup-code');
    expect(existsSync(codeFile)).toBe(true);
    const code = readFileSync(codeFile, 'utf8').trim();
    const res = await page.request.post('/api/v1/auth/setup', {
      headers: { Origin: ORIGIN },
      data: { code, username: USER, password: PASSWORDS[0] },
    });
    expect(res.status()).toBe(201);
    return;
  }
  for (const password of PASSWORDS) {
    const res = await page.request.post('/api/v1/auth/login', {
      headers: { Origin: ORIGIN },
      data: { username: USER, password },
    });
    if (res.status() === 200) return;
  }
  throw new Error('Could not sign in E2E user');
}

/** Signs in (AUTH_REQUIRED=true), opens the app and waits until logging is ready. */
async function openApp(page: Page) {
  await ensureSignedIn(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^Training [A-Z] (starten|fortsetzen)$/ })).toBeVisible();
}

async function start(page: Page): Promise<Set<string>> {
  const before = new Set(Object.keys((await server(page)).sessions));
  await page.getByRole('button', { name: /^Training [A-Z] starten$/ }).click();
  await expect(page).toHaveURL(/#training$/);
  return before;
}

async function newSession(page: Page, before: Set<string>): Promise<string> {
  let id = '';
  await expect(async () => {
    id = Object.keys((await server(page)).sessions).find((s) => !before.has(s)) ?? '';
    expect(id).not.toBe('');
  }).toPass();
  return id;
}

const unsent = (page: Page) => page.getByRole('button', { name: /nicht gesendet|Sendet/ });

test('logs a workout: start, finish and skip exercises, end', async ({ page }) => {
  await openApp(page);
  const before = await start(page);
  const exercises = page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) });
  await exercises.nth(0).getByRole('button', { name: 'Erledigt' }).click();
  await exercises.nth(1).getByRole('button', { name: 'Auslassen' }).click();
  await expect(page.getByLabel('2 von 7 Übungen erfasst').first()).toBeVisible();
  await page.getByRole('button', { name: 'Training beenden' }).click();
  await page.getByRole('button', { name: 'Training beenden' }).click();
  await expect(page).not.toHaveURL(/#training/);
  await expect(page.getByText(/Heute: Training [A-Z]/)).toBeVisible();

  const id = await newSession(page, before);
  await expect(async () => {
    const file = await server(page);
    expect(file.sessions[id].status).toBe('completed');
    expect(file.performance_entries.filter((e) => e.session_id === id).map((e) => e.entry_type)).toEqual([
      'reported_performance',
      'reported_skip',
    ]);
  }).toPass();
});

test('logs offline and sends every record exactly once when back online', async ({ page, context }) => {
  await openApp(page);
  const before = await start(page);
  const id = await newSession(page, before);

  await context.setOffline(true);
  const exercises = page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) });
  await exercises.nth(0).getByRole('button', { name: 'Erledigt' }).click();
  await exercises.nth(1).getByRole('button', { name: 'Erledigt' }).click();
  await exercises.nth(2).getByRole('button', { name: 'Auslassen' }).click();
  await page.getByRole('button', { name: 'Training beenden' }).click();
  await page.getByRole('button', { name: 'Training beenden' }).click();
  await expect(unsent(page)).toHaveText('4 Einträge nicht gesendet');
  // The workout shows on the device before the server has it.
  await expect(page.getByText(/Heute: Training [A-Z]/)).toBeVisible();

  await context.setOffline(false);
  await expect(unsent(page)).toBeHidden({ timeout: 15_000 });
  const file = await server(page);
  const entries = file.performance_entries.filter((e) => e.session_id === id);
  expect(entries).toHaveLength(3);
  expect(new Set(entries.map((e) => e.entry_id)).size).toBe(3);
  expect(file.sessions[id].status).toBe('completed');
});

test('continues a workout after a reload', async ({ page }) => {
  await openApp(page);
  await start(page);
  const exercises = page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) });
  await exercises.nth(0).getByRole('button', { name: 'Erledigt' }).click();
  await expect(page.getByLabel('1 von 7 Übungen erfasst').first()).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('1 von 7 Übungen erfasst').first()).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^Training [A-Z] fortsetzen$/ })).toBeVisible();
  await page.getByRole('button', { name: /fortsetzen$/ }).click();
  await page.getByRole('button', { name: /Training verwerfen/ }).click();
  await page.getByRole('button', { name: 'Training verwerfen' }).click();
  await expect(page.getByRole('button', { name: /^Training [A-Z] starten$/ })).toBeVisible();
});

test('adds an extra exercise without changing the plan', async ({ page }) => {
  await openApp(page);
  await start(page);
  const plansBefore = (await server(page)).plans;
  await page.getByRole('button', { name: 'Übung für heute hinzufügen' }).click();
  await page.getByLabel('Oder neue Übung').fill('Klimmzug');
  await page.getByLabel('Nur Wiederholungen').check();
  await page.getByRole('button', { name: 'Neue Übung hinzufügen' }).click();
  const extra = page.getByRole('listitem').filter({ hasText: 'Klimmzug' });
  await expect(extra.getByText('nur heute')).toBeVisible();
  await extra.getByRole('button', { name: 'Erledigt' }).click();
  await page.getByRole('button', { name: 'Training beenden' }).click();
  await page.getByRole('button', { name: 'Training beenden' }).click();
  await expect(page).not.toHaveURL(/#training/);
  await expect(unsent(page)).toBeHidden({ timeout: 15_000 });
  const file = await server(page);
  expect(file.performance_entries.some((e) => (e as { exercise_id?: string }).exercise_id === 'klimmzug')).toBe(true);
  expect(JSON.stringify(file.plans)).not.toContain('klimmzug');
  if (plansBefore) expect(file.plans).toEqual(plansBefore);
});

test('exports a valid file with a device backup', async ({ page }) => {
  await openApp(page);
  await page.getByRole('navigation', { name: 'Navigation' }).getByRole('link', { name: 'Mehr' }).click();
  await expect(page).toHaveURL(/#mehr$/);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportieren' }).click();
  const file = JSON.parse(await (await (await download).createReadStream()).toArray().then((c) => Buffer.concat(c).toString('utf8')));
  expect(file.schema_version).toBe(1);
  expect(Array.isArray(file.performance_entries)).toBe(true);
  expect(file.device_backup).toMatchObject({ rejected: [], draft: null });
});

test('expands calendar on the calm start page, navigates tabs, and hides nav during workout', async ({ page }) => {
  await openApp(page);
  const calBtn = page.getByRole('button', { name: /Kalender & Tagesdetails/ });
  await calBtn.click();
  await expect(page.getByRole('group', { name: /Trainingstage der letzten/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bearbeiten' }).first()).toBeVisible();

  const nav = page.getByRole('navigation', { name: 'Navigation' });
  await expect(nav).toBeVisible();
  await nav.getByRole('link', { name: 'Muskeln' }).click();
  await expect(page).toHaveURL(/#muskelkarte$/);
  await nav.getByRole('link', { name: 'Gewicht' }).click();
  await expect(page).toHaveURL(/#gewicht$/);
  await nav.getByRole('link', { name: 'Pläne' }).click();
  await expect(page).toHaveURL(/#plaene$/);
  await nav.getByRole('link', { name: 'Start' }).click();
  await start(page);
  await expect(nav).toBeHidden();
});

test('switches language to English and keeps it after reload', async ({ page }) => {
  await openApp(page);
  await page.getByRole('navigation', { name: 'Navigation' }).getByRole('link', { name: 'Mehr' }).click();
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-CH');

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Navigation' }).getByRole('link', { name: 'Home' }).click();
  await expect(page.getByRole('button', { name: /^Start workout [A-Z]$/ })).toBeVisible();
  await expect(page.getByText(/weeks in a row|week in a row/)).toBeVisible();
});
