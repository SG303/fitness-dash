import { copyFileSync, mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Connect, Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createHandler } from './log/server.ts';

/**
 * Serves the data files and the log service during `vite dev` and `vite
 * preview`, at the URLs Caddy uses in production. trainingsdaten.json is a
 * temporary copy of the one in DATA_DIR, so logged records show up on reload
 * and the original stays untouched; gewichtsdaten.json comes from WEIGHT_DIR.
 * Both default to the sample data.
 */
function dataFiles(): Plugin {
  function handler(): Connect.NextHandleFunction {
    const copy = join(mkdtempSync(join(tmpdir(), 'fitness-dash-')), 'trainingsdaten.json');
    copyFileSync(resolve(process.env.DATA_DIR ?? 'sample-data', 'trainingsdaten.json'), copy);
    // The dev server has no fixed origin; it only ever runs on a test machine.
    const api = createHandler({ file: copy, origin: null });
    const files: Record<string, string> = {
      '/data/trainingsdaten.json': copy,
      '/data/gewichtsdaten.json': resolve(process.env.WEIGHT_DIR ?? 'sample-data', 'gewichtsdaten.json'),
    };
    return (req, res, next) => {
      const path = req.url?.split('?')[0] ?? '';
      if (path.startsWith('/api/')) return void api(req, res);
      const file = files[path];
      if (!file) return next();
      readFile(file)
        .then((body) => {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.end(body);
        })
        .catch(() => {
          res.statusCode = 404;
          res.end();
        });
    };
  }
  return {
    name: 'data-files',
    configureServer: (server) => void server.middlewares.use(handler()),
    configurePreviewServer: (server) => void server.middlewares.use(handler()),
  };
}

export default defineConfig({
  plugins: [svelte(), dataFiles()],
  server: { port: 5173 },
  preview: { port: 4173 },
  test: { include: ['src/**/*.test.ts', 'withings/**/*.test.ts', 'log/**/*.test.ts'] },
});
