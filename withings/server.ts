/**
 * Optional sync service: connects one Withings account once (OAuth), then
 * writes the user's weight measurements to gewichtsdaten.json every
 * SYNC_MINUTES. Caddy forwards /withings/* here; GET /health is internal for
 * the container healthcheck.
 */
import { randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WithingsError,
  authorizeUrl,
  fetchMeasureGroups,
  requestToken,
  toWeightFile,
  type Config,
  type Fetch,
  type Tokens,
} from './withings.ts';

const PORT = 8080;
const SYNC_MINUTES = 15;
/** How long a started connection may take until Withings sends the browser back. */
const LOGIN_TTL_MS = 10 * 60_000;

const SKIP_REASONS: Record<number, string> = {
  1: 'von der Waage, möglicherweise von einer anderen Person',
  4: 'Startwert bei der Kontoeröffnung',
};

function readConfig(): Config {
  const { WITHINGS_CLIENT_ID, WITHINGS_CLIENT_SECRET, WITHINGS_REDIRECT_URI } = process.env;
  if (!WITHINGS_CLIENT_ID || !WITHINGS_CLIENT_SECRET || !WITHINGS_REDIRECT_URI) {
    console.error('Set WITHINGS_CLIENT_ID, WITHINGS_CLIENT_SECRET and WITHINGS_REDIRECT_URI in .env.');
    process.exit(1);
  }
  return { clientId: WITHINGS_CLIENT_ID, clientSecret: WITHINGS_CLIENT_SECRET, redirectUri: WITHINGS_REDIRECT_URI };
}

export interface ServerOptions {
  config: Config;
  tokenFile: string;
  outFile: string;
  version: string;
  fetchImpl?: Fetch;
}

const escape = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function send(res: ServerResponse, code: number, body: string, headers: Record<string, string> = {}) {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

function sendJson(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const redirect = (res: ServerResponse, location: string) => send(res, 303, '', { Location: location });

export function createWithingsService(options: ServerOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  let tokens: Tokens | null = null;
  const logins = new Map<string, number>();
  const status = {
    lastSync: null as string | null,
    timezone: 'UTC',
    kept: 0,
    skipped: {} as Record<number, number>,
    error: null as string | null,
  };

  /** Writes next to the target and renames, so readers never see half a file. */
  async function writeAtomic(path: string, content: string, mode: number) {
    await writeFile(`${path}.tmp`, content, { mode });
    await rename(`${path}.tmp`, path);
  }

  async function loadTokens(): Promise<Tokens | null> {
    try {
      tokens = JSON.parse(await readFile(options.tokenFile, 'utf8')) as Tokens;
    } catch {
      tokens = null;
    }
    return tokens;
  }

  async function saveTokens(next: Tokens) {
    tokens = next;
    await writeAtomic(options.tokenFile, JSON.stringify(next), 0o600);
  }

  async function syncOnce() {
    if (!tokens) return;
    try {
      // Withings replaces the refresh token on every refresh; the new one is saved right away.
      if (tokens.expires_at - 60 < Date.now() / 1000) {
        await saveTokens(await requestToken(fetchImpl, options.config, { refresh_token: tokens.refresh_token }, Date.now()));
      }
      const { groups, timezone } = await fetchMeasureGroups(fetchImpl, tokens.access_token);
      const { file, skipped } = toWeightFile(groups, timezone, new Date());
      await writeAtomic(options.outFile, JSON.stringify(file), 0o644);
      Object.assign(status, {
        lastSync: file.updated_at,
        timezone,
        kept: file.measurements.length,
        skipped,
        error: null,
      });
      console.log(`Synced ${file.measurements.length} measurements; left out by attrib: ${JSON.stringify(skipped)}`);
    } catch (e) {
      status.error = e instanceof Error ? e.message : String(e);
      console.error(`Sync failed: ${status.error}`);
      // A rejected access token is refreshed on the next run.
      if (e instanceof WithingsError && tokens) tokens.expires_at = 0;
    }
  }

  let running: Promise<void> | null = null;
  /** One sync at a time: two refreshes in parallel would invalidate each other's refresh token. */
  function sync(): Promise<void> {
    running ??= syncOnce().finally(() => (running = null));
    return running;
  }

  function statusPage(): string {
    const time = (iso: string) => new Date(iso).toLocaleString('de-CH', { timeZone: status.timezone });
    const skipped = Object.entries(status.skipped).map(
      ([attrib, n]) => `<li>${n} × ${escape(SKIP_REASONS[Number(attrib)] ?? `unbekannte Zuordnung (attrib ${attrib})`)}</li>`,
    );
    const lines = !tokens
      ? ['<p>Nicht verbunden.</p>']
      : [
          '<p>Verbunden.</p>',
          status.lastSync
            ? `<p>Letzter Abgleich ${time(status.lastSync)}: ${status.kept} Messungen übernommen.</p>`
            : '<p>Noch kein Abgleich.</p>',
          skipped.length ? `<p>Weggelassen:</p><ul>${skipped.join('')}</ul>` : '',
          status.error ? `<p class="error">Letzter Abgleich fehlgeschlagen: ${escape(status.error)}</p>` : '',
        ];
    return `<!doctype html>
<html lang="de-CH">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Withings – Fitness-Dash</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; line-height: 1.5; }
  body { max-width: 34rem; margin: 0 auto; padding: 1.5rem 1rem; }
  .error { color: #c0392b; }
  a.button { display: inline-block; margin-right: 0.5rem; padding: 0.5rem 1rem; border: 1px solid; border-radius: 999px; color: inherit; font-weight: 600; text-decoration: none; }
</style>
<h1>Withings</h1>
${lines.join('\n')}
<p>Es zählen nur Messungen, die Withings sicher deinem Profil zuordnet. Ordnest du eine unsichere Messung in der Withings-App dir zu, erscheint sie beim nächsten Abgleich (alle ${SYNC_MINUTES} Minuten).</p>
<p><a class="button" href="/withings/connect">${tokens ? 'Neu verbinden' : 'Mit Withings verbinden'}</a> <a class="button" href="/">Zum Dashboard</a></p>
</html>`;
  }

  async function handler(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method !== 'GET') return send(res, 405, '');
    try {
      switch (url.pathname) {
        case '/health':
          return sendJson(res, 200, { status: 'ok', version: options.version });
        case '/withings/':
          return send(res, 200, statusPage());
        case '/withings/connect': {
          const state = randomBytes(16).toString('hex');
          logins.set(state, Date.now());
          return redirect(res, authorizeUrl(options.config, state));
        }
        case '/withings/callback': {
          const state = url.searchParams.get('state') ?? '';
          const started = logins.get(state);
          logins.delete(state);
          if (!started || Date.now() - started > LOGIN_TTL_MS) {
            return send(res, 400, 'Anmeldung abgelaufen oder ungültig. <a href="/withings/">Zurück</a>');
          }
          const code = url.searchParams.get('code');
          if (!code) return send(res, 400, 'Zugriff nicht erteilt. <a href="/withings/">Zurück</a>');
          // The code is only valid for 30 seconds: exchange it right away.
          await saveTokens(await requestToken(fetchImpl, options.config, { code }, Date.now()));
          await sync();
          return redirect(res, '/withings/');
        }
        default:
          return send(res, 404, 'Nicht gefunden.');
      }
    } catch (e) {
      console.error(e);
      return send(res, 500, `Fehler: ${escape(e instanceof Error ? e.message : String(e))} <a href="/withings/">Zurück</a>`);
    }
  }

  return { handler, loadTokens, sync };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
  const version = pkg.version ?? 'dev';
  const service = createWithingsService({
    config: readConfig(),
    tokenFile: join(process.env.STATE_DIR ?? '/state', 'tokens.json'),
    outFile: join(process.env.OUT_DIR ?? '/out', 'gewichtsdaten.json'),
    version,
  });
  createServer((req, res) => void service.handler(req, res)).listen(PORT, () =>
    console.log(`Listening on ${PORT} (v${version})`),
  );
  await service.loadTokens();
  void service.sync();
  setInterval(() => void service.sync(), SYNC_MINUTES * 60_000);
  process.on('SIGTERM', () => process.exit(0));
}
