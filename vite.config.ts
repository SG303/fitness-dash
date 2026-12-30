import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { Connect, Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createHandler } from './log/server.ts';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * Serves the data files and the log service during `vite dev` and `vite
 * preview`, at the URLs Caddy proxies in production. trainingsdaten.json is a
 * temporary copy of the one in DATA_DIR, so logged records show up on reload
 * and the original stays untouched; gewichtsdaten.json comes from WEIGHT_DIR.
 * Both default to the sample data.
 */
function dataFiles(): Plugin {
  function handler(): Connect.NextHandleFunction {
    let dir: string;
    if (process.env.E2E_TEMP_DIR) {
      dir = resolve(process.env.E2E_TEMP_DIR);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
    } else {
      dir = mkdtempSync(join(tmpdir(), 'fitness-dash-'));
    }
    const copy = join(dir, 'trainingsdaten.json');
    copyFileSync(resolve(process.env.DATA_DIR ?? 'sample-data', 'trainingsdaten.json'), copy);
    const weightFile = resolve(process.env.WEIGHT_DIR ?? 'sample-data', 'gewichtsdaten.json');
    const authRequired = process.env.AUTH_REQUIRED !== 'false';
    // The dev server has no fixed origin; it only ever runs on a test machine.
    const api = createHandler({
      file: copy,
      dataDir: dir,
      weightFile,
      version,
      origin: null,
      authRequired,
      backupDir: join(dir, 'backups'),
      initSetupCode: true,
    });
    void api.backupManager.init(false);
    return (req, res, next) => {
      const path = req.url?.split('?')[0] ?? '';
      if (path.startsWith('/api/') || path === '/data/trainingsdaten.json' || path === '/data/gewichtsdaten.json') {
        return void api(req, res);
      }
      return next();
    };
  }
  return {
    name: 'data-files',
    configureServer: (server) => void server.middlewares.use(handler()),
    configurePreviewServer: (server) => void server.middlewares.use(handler()),
  };
}

/**
 * Writes the list of all built files and a hash of their content into
 * dist/sw.js, so every release installs a new service worker that caches the
 * complete shell before it takes over.
 */
function precache(): Plugin {
  let outDir = 'dist';
  return {
    name: 'precache',
    apply: 'build',
    configResolved: (config) => void (outDir = resolve(config.root, config.build.outDir)),
    closeBundle() {
      const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => relative(outDir, join(f.parentPath, f.name)).split('\\').join('/'))
        .filter((f) => f !== 'sw.js')
        .sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)));
      const urls = ['/', ...files.filter((f) => f !== 'index.html').map((f) => `/${f}`)];
      const sw = join(outDir, 'sw.js');
      const source = readFileSync(sw, 'utf8');
      const built = source
        .replace("const VERSION = 'dev';", `const VERSION = '${hash.digest('hex').slice(0, 12)}';`)
        .replace("const PRECACHE = ['/'];", `const PRECACHE = ${JSON.stringify(urls)};`);
      if (built === source) throw new Error('sw.js placeholders not found');
      writeFileSync(sw, built);
    },
  };
}

export default defineConfig({
  plugins: [svelte(), dataFiles(), precache()],
  server: { port: 5173 },
  preview: { port: 4173 },
  test: { include: ['src/**/*.test.ts', 'withings/**/*.test.ts', 'log/**/*.test.ts'] },
});
