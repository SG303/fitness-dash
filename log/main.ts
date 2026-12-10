/** Starts the log service. Configuration comes from the environment. */
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createHandler, readData } from './server.ts';

const PORT = 8080;
const FILE = join(process.env.DATA_DIR ?? '/data', 'trainingsdaten.json');
const ORIGIN = process.env.APP_ORIGIN?.trim();

if (!ORIGIN) {
  console.error('Set APP_ORIGIN to the origin of the app, e.g. https://fitness.example.com.');
  process.exit(1);
}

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

const server = createServer(createHandler({ file: FILE, origin: ORIGIN }));
server.listen(PORT, () => console.log(`Listening on ${PORT}, accepting records from ${ORIGIN}`));

// Stop taking requests, let running ones (and their writes) finish, then exit.
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
  server.closeIdleConnections();
});
