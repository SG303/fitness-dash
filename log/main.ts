/** Starts the log service. Configuration comes from the environment. */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createHandler, readData } from './server.ts';

const PORT = 8080;
const FILE = join(process.env.DATA_DIR ?? '/data', 'trainingsdaten.json');
const WEIGHT_DIR = process.env.WEIGHT_DIR?.trim() ?? '';
const WEIGHT_FILE = WEIGHT_DIR ? join(WEIGHT_DIR, 'gewichtsdaten.json') : null;
const RAW_ORIGIN = process.env.APP_URL?.trim() || process.env.APP_ORIGIN?.trim() || '';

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

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
const VERSION = pkg.version ?? 'dev';

// Counts for checks after a cutover; a missing file is reported, never created.
try {
  const data = await readData(FILE);
  const count = (v: unknown) => (Array.isArray(v) ? v.length : Object.keys(v ?? {}).length);
  console.log(
    `Data file ${FILE}: revision ${Number(data.revision ?? 0)}, ${count(data.sessions)} sessions, ` +
      `${count(data.performance_entries)} entries, ${data.plans ? count(data.plans) : 'no stored'} plans`,
  );
} catch (e) {
  console.error(`Data file ${FILE} not usable: ${(e as Error).message}. Writes answer 503 until it is fixed.`);
}

const handler = createHandler({ file: FILE, weightFile: WEIGHT_FILE, version: VERSION, origin: ORIGIN });
const server = createServer(handler);
server.listen(PORT, () => console.log(`Listening on ${PORT} (v${VERSION}), accepting records from ${ORIGIN}`));

// Stop taking requests, let running ones (and their writes) finish, then exit.
// Running requests finish their write and their whole answer before the server closes;
// closing first could cut answers that are still being sent.
process.on('SIGTERM', () => {
  void handler.drain().then(() => {
    server.close();
    process.exit(0);
  });
});
