/**
 * Log service: the only writer of trainingsdaten.json. It takes batches of
 * records from the app (POST /api/records), applies them with the shared
 * rules of src/lib/records.ts and writes the file atomically before it
 * answers. Caddy forwards /api/* here; the service is not reachable otherwise.
 *
 * No state in memory: every batch reads the file from disk inside the write
 * lock, so an answer never acknowledges something that is not on disk.
 */
import { randomBytes } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { MAX_BATCH_BYTES, applyRecords, checkBatch, checkFile, revisionOf } from '../src/lib/records.ts';

export interface Options {
  /** Path of trainingsdaten.json. */
  file: string;
  /** Optional path of gewichtsdaten.json; null when Withings is not set up. */
  weightFile?: string | null;
  /** App version reported by GET /api/health. */
  version?: string;
  /** The app's origin (scheme, host, port); POSTs from any other origin are refused. Null only for the dev server. */
  origin: string | null;
  /** Writes the new content; replaceable in tests to simulate a failing disk. */
  write?: (path: string, content: string) => Promise<void>;
  /** Syncs the file and its directory to disk; replaceable in tests. */
  flush?: (path: string) => Promise<void>;
  now?: () => Date;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Temp file in the same directory → fsync → rename → fsync of the directory: the file is either old or new, also after a power loss. */
export async function writeAtomic(path: string, content: string): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await open(temp, 'wx', 0o644);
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
  await syncDir(path);
}

async function syncDir(path: string): Promise<void> {
  const dir = await open(dirname(path), 'r');
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}

/**
 * Syncs the file and its directory. Runs before answering a batch that wrote
 * nothing: an earlier write may have renamed the file but failed to sync the
 * directory, and its records must not be acknowledged before they are durable.
 */
export async function flushFile(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
  await syncDir(path);
}

/** Reads and checks the data file. The service never creates it: a missing or broken file is an operator error. */
export async function readData(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new HttpError(503, code === 'ENOENT' ? 'data file missing' : `data file unreadable (${code})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new HttpError(503, 'data file is not valid JSON');
  }
  const problem = checkFile(json);
  if (problem) throw new HttpError(503, `data file invalid: ${problem}`);
  return json as Record<string, unknown>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (declared > MAX_BATCH_BYTES) return reject(new HttpError(413, 'body too large'));
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BATCH_BYTES) {
        reject(new HttpError(413, 'body too large'));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function sendFileJson(res: ServerResponse, body: Buffer) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-cache' });
  res.end(body);
}

async function readRawFile(path: string | null | undefined): Promise<Buffer> {
  if (!path) throw new HttpError(404, 'not found');
  try {
    return await readFile(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new HttpError(404, 'not found');
    throw new HttpError(503, `data file unreadable (${code})`);
  }
}

export function createHandler(options: Options) {
  const write = options.write ?? writeAtomic;
  const flush = options.flush ?? flushFile;
  const now = options.now ?? (() => new Date());
  const version = options.version ?? 'dev';
  let queue: Promise<unknown> = Promise.resolve();
  let active = 0;
  let idle: (() => void) | null = null;
  let stopping = false;

  /** Writes run one after another; each sees the file the previous one wrote. */
  function serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  function checkRequest(req: IncomingMessage) {
    // A JSON content type forces a CORS preflight, which is never answered.
    if (req.headers['content-type'] !== 'application/json') throw new HttpError(415, 'content type must be application/json');
    if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'cross-site request');
    const origin = req.headers.origin;
    if (origin === 'null' || (options.origin !== null && origin !== options.origin)) throw new HttpError(403, 'origin not allowed');
  }

  async function postRecords(req: IncomingMessage) {
    checkRequest(req);
    const text = await readBody(req);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'body is not valid JSON');
    }
    const batch = checkBatch(json);
    if ('error' in batch) throw new HttpError(400, batch.error);

    return serialized(async () => {
      const data = await readData(options.file);
      const revision = revisionOf(data);
      // A file older than what the client already confirmed: the server was restored from a backup.
      if (!batch.recovery && revision < batch.base_revision) return { status: 409, body: { error: 'server restored', revision } };
      const { file, results, changed } = applyRecords(data, batch.records);
      if (!changed && !batch.recovery) {
        await flush(options.file);
        return { status: 200, body: { results, revision, file: data } };
      }
      const next = (batch.recovery ? Math.max(revision, batch.base_revision) : revision) + 1;
      if (next > Number.MAX_SAFE_INTEGER) throw new HttpError(400, 'revision too large');
      file.revision = next;
      file.updated_at = now().toISOString();
      await write(options.file, `${JSON.stringify(file, null, 2)}\n`);
      return { status: 200, body: { results, revision: file.revision, file } };
    });
  }

  async function health() {
    try {
      await readData(options.file);
      return { status: 200, body: { status: 'ok', version } };
    } catch (e) {
      return { status: 503, body: { status: 'unhealthy', version, error: (e as Error).message } };
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    active += 1;
    try {
      if (stopping) {
        res.setHeader('Connection', 'close');
        sendJson(res, 503, { error: 'shutting down' });
      } else {
        await route(req, res);
      }
      // A request counts until its answer is fully handed to the system, or the client is gone.
      if (!res.writableFinished && !res.destroyed) {
        await new Promise<void>((resolve) => {
          res.once('finish', resolve);
          res.once('close', resolve);
        });
      }
    } finally {
      active -= 1;
      if (active === 0) idle?.();
    }
  }

  /**
   * For a graceful shutdown: refuses new requests and resolves once every
   * running request has written its data and sent its answer.
   */
  handle.drain = async (): Promise<void> => {
    stopping = true;
    while (active > 0) await new Promise<void>((resolve) => (idle = resolve));
    await queue;
  };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    try {
      if (path === '/data/trainingsdaten.json' || path === '/data/gewichtsdaten.json') {
        if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
        const target = path === '/data/trainingsdaten.json' ? options.file : options.weightFile;
        sendFileJson(res, await readRawFile(target));
        return;
      }
      let result: { status: number; body: unknown };
      if (path === '/api/health' && req.method === 'GET') result = await health();
      else if (path === '/api/records' && req.method === 'POST') result = await postRecords(req);
      else if (path === '/api/health' || path === '/api/records') throw new HttpError(405, 'method not allowed');
      else throw new HttpError(404, 'not found');
      if (result.status === 503) console.error(`Unhealthy: ${(result.body as { error: string }).error}`);
      sendJson(res, result.status, result.body);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status >= 500) console.error(e);
      // Nothing was written, so nothing is acknowledged: the client sends the batch again.
      sendJson(res, status, { error: e instanceof HttpError ? e.message : 'write failed' });
    }
  }

  return handle;
}
