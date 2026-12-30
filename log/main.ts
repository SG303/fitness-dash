/** Starts the log service. Configuration comes from the environment. */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { ensureSetupCode } from './auth.ts';
import { BackupManager, ensureVersionBackup, openAuthDb, type AuthDb } from './db.ts';
import { createHandler, readData } from './server.ts';

const PORT = 8080;
const DATA_DIR = process.env.DATA_DIR?.trim() || '/data';
const FILE = join(DATA_DIR, 'trainingsdaten.json');
const AUTH_DB_PATH = join(DATA_DIR, 'auth.db');
const WEIGHT_DIR = process.env.WEIGHT_DIR?.trim() ?? '';
const WEIGHT_FILE = WEIGHT_DIR ? join(WEIGHT_DIR, 'gewichtsdaten.json') : null;
const RAW_ORIGIN = process.env.APP_URL?.trim() || process.env.APP_ORIGIN?.trim() || '';
const BACKUP_DIR = process.env.BACKUP_DIR?.trim() || join(DATA_DIR, 'backups');
const RAW_BACKUP_KEEP = process.env.BACKUP_KEEP?.trim() || '14';
const TZ = process.env.TZ?.trim() || 'Europe/Zurich';
const RAW_AUTH_REQUIRED = process.env.AUTH_REQUIRED?.trim() || 'true';

/** Only a plain http(s) origin: scheme, host and optional port, no path or query. */
function parseOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.search || url.hash || url.username || url.password) return null;
    if (url.pathname !== '/' && url.pathname !== '') return null;
    return url.origin;
  } catch {
    return null;
  }
}

const ORIGIN = parseOrigin(RAW_ORIGIN);
if (!ORIGIN) {
  console.error('Set APP_URL (or APP_ORIGIN) to the origin of the app, e.g. https://fitness.example.com (no path).');
  process.exit(1);
}

if (RAW_AUTH_REQUIRED !== 'true' && RAW_AUTH_REQUIRED !== 'false') {
  console.error(`Invalid AUTH_REQUIRED="${RAW_AUTH_REQUIRED}" (expected "true" or "false").`);
  process.exit(1);
}
const AUTH_REQUIRED = RAW_AUTH_REQUIRED === 'true';

const BACKUP_KEEP = Number(RAW_BACKUP_KEEP);
if (!Number.isInteger(BACKUP_KEEP) || BACKUP_KEEP < 1 || BACKUP_KEEP > 365) {
  console.error(`Invalid BACKUP_KEEP="${RAW_BACKUP_KEEP}" (expected integer 1..365).`);
  process.exit(1);
}

try {
  new Intl.DateTimeFormat('en-GB', { timeZone: TZ });
} catch {
  console.error(`Invalid TZ="${TZ}" (expected an IANA timezone such as Europe/Zurich).`);
  process.exit(1);
}

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
const VERSION = pkg.version ?? 'dev';

// Open auth.db (runs mandatory pre-migration backup before pending migrations).
let authDb: AuthDb;
try {
  authDb = openAuthDb(AUTH_DB_PATH, { backupDir: BACKUP_DIR });
} catch (e) {
  console.error(`${new Date().toISOString()} FATAL failed to open ${AUTH_DB_PATH}: ${(e as Error).message}`);
  process.exit(1);
}

// Mandatory pre-version backup whenever a new app version starts against an existing database.
try {
  const versionBackup = await ensureVersionBackup({
    authDb,
    currentVersion: VERSION,
    trainingFile: FILE,
    readTrainingData: readData,
    backupDir: BACKUP_DIR,
  });
  if (versionBackup.backedUp) {
    console.log(
      `${new Date().toISOString()} INFO Pre-version backup created (${versionBackup.previousVersion ?? 'unknown'} -> ${VERSION})`,
    );
  }
} catch (e) {
  console.error(`${new Date().toISOString()} FATAL pre-version backup failed: ${(e as Error).message}`);
  authDb.close();
  process.exit(1);
}

// Create one-time setup code while no account exists (logs path only, never the code).
try {
  await ensureSetupCode(DATA_DIR, authDb);
} catch (e) {
  console.error(`${new Date().toISOString()} FATAL failed to prepare setup code: ${(e as Error).message}`);
  authDb.close();
  process.exit(1);
}

// Counts for checks after a cutover; a missing file is reported, never created.
try {
  const data = await readData(FILE);
  const count = (v: unknown) => (Array.isArray(v) ? v.length : Object.keys(v ?? {}).length);
  console.log(
    `${new Date().toISOString()} INFO Data file ${FILE}: revision ${Number(data.revision ?? 0)}, ${count(data.sessions)} sessions, ` +
      `${count(data.performance_entries)} entries, ${data.plans ? count(data.plans) : 'no stored'} plans`,
  );
} catch (e) {
  console.error(`${new Date().toISOString()} WARN Data file ${FILE} not usable: ${(e as Error).message}. Writes answer 503 until it is fixed.`);
}

const backupManager = new BackupManager({
  authDb,
  trainingFile: FILE,
  readTrainingData: readData,
  backupDir: BACKUP_DIR,
  keep: BACKUP_KEEP,
  timeZone: TZ,
});

// Start daily 03:00 backup scheduler (and catch up if last backup > 24 h old).
void backupManager.init(true).then((status) => {
  if (status.ok) {
    console.log(`${new Date().toISOString()} INFO Backups ready: ${status.count}/${status.keep}, last=${status.lastBackupAt ?? 'none'}`);
  } else {
    console.error(`${new Date().toISOString()} WARN Backup error: ${status.error}`);
  }
});

const handler = createHandler({
  file: FILE,
  dataDir: DATA_DIR,
  weightFile: WEIGHT_FILE,
  version: VERSION,
  origin: ORIGIN,
  authRequired: AUTH_REQUIRED,
  authDb,
  backupDir: BACKUP_DIR,
  backupKeep: BACKUP_KEEP,
  timeZone: TZ,
  backupManager,
});

const server = createServer(handler);
server.listen(PORT, () => {
  console.log(
    `${new Date().toISOString()} INFO Listening on ${PORT} (v${VERSION}), authRequired=${AUTH_REQUIRED}, origin=${ORIGIN}`,
  );
});

function shutdown() {
  backupManager.stop();
  void handler.drain().then(() => {
    authDb.close();
    server.close();
    process.exit(0);
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
