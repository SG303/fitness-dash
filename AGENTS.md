# fitness-dash

Personal, mobile-first dashboard for a gym log: a static Svelte app served by
Caddy in a container, reading `trainingsdaten.json`, whose only writer is the
log service in `log/` (it replaces the Hermes agent that wrote the history). Public repository.

Follows the SG303 baseline v2 (`sgstack/global/AGENTS.md`,
`sgstack/baseline/tools.md`). If you cannot read those: work on a branch,
open a PR, merge only with green checks (squash); never commit secrets or
personal data; English for everything in the repo; talk to me in German.

## Commands

- Setup: `npm ci`
- Test: `npm test`
- End-to-end: `npm run test:e2e` (Playwright against the built app and the
  real log service handler on a temp copy of the sample data; first run
  `npx playwright install chromium`)
- Docker smoke test: `./scripts/docker-smoke.sh` (builds and starts the three
  images with sample data, without real credentials; needs only Docker)
- Lint and types: `npm run lint && npm run typecheck`
- Run locally: `npm run dev` (binds 0.0.0.0, port 5173, temp copy of the
  sample data; `DATA_DIR=<dir>` copies real data instead)
- Run as a service: `docker compose up -d --build` (port and `APP_URL` from
  `.env`, default port 8090)
- With the Withings sync: `docker compose --profile withings up -d --build`

## Release

Locally the containers are built with `docker compose`. Merging a new version
to `main` publishes it: the `release` job in `ci.yml` pushes three images to
GHCR (linux/amd64) with the tags `X.Y.Z` and `X.Y`:
`ghcr.io/sg303/fitness-dash` (web), `ghcr.io/sg303/fitness-dash-log` and
`ghcr.io/sg303/fitness-dash-withings`. Then it creates the tag `vX.Y.Z` and
the GitHub release with the CHANGELOG section as notes.

1. In a PR: set `version` in `package.json` (run `npm install
   --package-lock-only` to sync the lockfile) and move `## [Unreleased]` in
   CHANGELOG.md to `## [X.Y.Z] - YYYY-MM-DD`, with compare links at the bottom.
2. Merge the PR. Once `test` and `docker` pass on `main`, the version is
   published if its tag does not exist yet; without a new version nothing
   happens. Never push, move or reuse a tag by hand. If the run fails, re-run
   it: the tag comes last, so the images are simply pushed again.
3. New packages on GHCR start private: the owner makes them public once in
   the package settings.

## Conventions

- All data logic lives in `src/lib/model.ts` as pure functions with tests in
  `src/lib/model.test.ts`. Components in `src/components/` only render.
- Records (the changes the app logs: entries, sessions, comments, plans), their
  validation and how they are applied to the raw file live in
  `src/lib/records.ts`, tested in `src/lib/records.test.ts`. The browser, the
  log service and the dev server share this module, so it uses only erasable
  TypeScript syntax and has no runtime imports. Its limits (`MAX_BATCH_*`,
  field lengths) are constants at its top.
- Dates are `YYYY-MM-DD` strings; arithmetic uses UTC day numbers
  (`src/lib/dates.ts`). "Today" comes from the `timezone` field of the data.
- The log service owns `trainingsdaten.json`; the browser never writes it
  directly, only through records. Hermes-only fields in the file (such as
  `performance_entry_ids`) are kept untouched.
  A correction is a new entry with `corrects_entry_id` set to the entry it
  replaces; the dashboard drops the replaced entry, and an entry of type
  `retracted` removes it. Sessions `in_progress` or `retracted` do not count.
- Plans (`plans` in the file, keys `A` … `Z`) rotate in alphabetical key
  order. While the file has no `plans`, they are derived from the latest
  workout of each plan; the first workout start or plan edit stores them
  (`storeDerivedPlans`), so deviations never change a plan. Plan display
  names take precedence over `EXERCISE_NAMES`.
- Rules with tuning knobs are constants at the top of `model.ts`
  (`WEEKLY_TARGET`, `STALL_SESSIONS`, `VOLUME_WEEKS`,
  `DURATION_WORKOUTS`, `MUSCLE_PERIODS`, `SECONDARY_WEIGHT`, `LOAD_STEPS`,
  `WEIGHT_PERIODS`, `WEIGHT_DEFAULT_PERIOD`, `WEIGHT_TEASER_WEEKS`,
  `TREND_HALF_LIFE`, `TREND_GAP_DAYS`).
- The exercise → muscle mapping is `EXERCISE_MUSCLES` in `model.ts`, keyed by
  `exercise_id`; muscle groups and their German names are `MUSCLES`. When
  Hermes logs a new exercise, add it there (the muscle map names unmapped
  exercises). Short display names for exercises whose Hermes name is too
  long go in `EXERCISE_NAMES`. Hermes and `trainingsdaten.json` know
  nothing about muscles.
- Navigation has no router: the muscle map is the page at `#muskelkarte`,
  the weight the page at `#gewicht`, the active workout `#training`, the
  plan editor `#plaene` and settings `#mehr` (`App.svelte` switches on the
  hash). Phone (< 900 px) uses a bottom tab bar and PC (≥ 900 px) a left
  sidebar; both hide during focused views (`#training` and workout edits,
  `Esc` returns on PC). Keep all pages in the main bundle, no lazy chunk, so
  the service worker caches them for offline use.
- Logging is local-first. `src/lib/training.ts` (draft, records of a
  workout, plan edits, export) and `src/lib/sync.ts` (replace rule, batches,
  recovery) are pure and tested in `training.test.ts`; `src/lib/store.ts`
  is the IndexedDB store (one transaction per change) and
  `src/lib/device.svelte.ts` the sync loop and the reactive device state.
  The view is the confirmed server file plus the unsent records; a server
  file replaces the confirmed one only with a higher `revision` and all known
  IDs. Logging switches on per origin once `/api/health` answered.
- The weight is independent of the training data: `App.svelte` loads
  `gewichtsdaten.json` on its own, caches it on its own and hides everything
  about weight when the file is missing (404). Errors of one file never
  affect the other.
- The body figure in `src/lib/body-art.ts` is path data from
  react-native-body-highlighter (MIT); keep its licence header. The step
  colours `--load-1` … `--load-5` and the figure colours `--fig-*` in
  `app.css` were checked for clear steps against the body in both themes.
- Mount the data directory, not the file: the log service replaces the file, and a
  single-file bind mount would keep the old inode. Caddy does not mount the data
  or weight directories at all; it proxies `/data/trainingsdaten.json`,
  `/data/gewichtsdaten.json` and `/api/*` to `log:8080` and blocks
  `/api/internal/*` with `404`.
- The log service lives in `log/`: `db.ts` holds all `node:sqlite` access
  (`$DATA_DIR/auth.db` with WAL, `foreign_keys = ON`, `busy_timeout = 5000`,
  `user_version` migrations with mandatory pre-migration backup, `app_meta`
  version tracking with mandatory verified pre-version backups whenever a new
  app version starts against an existing database, and daily 03:00 backups via
  `VACUUM INTO` + `PRAGMA integrity_check` alongside validated copies of
  `trainingsdaten.json` in `BACKUP_DIR`, keeping `BACKUP_KEEP` snapshots),
  `auth.ts` holds setup codes (`$DATA_DIR/setup-code`, mode `0600`), scrypt
  password hashing, concurrency-safe rate limiting (5 attempts / 60 s per IP
  and per username, counted before scrypt), `fitness_dash_session` cookies
  (`HttpOnly`, `SameSite=Lax`, 90-day server inactivity TTL) and Origin checks,
  `reset-password.ts` is the server-side reset CLI, `server.ts` holds the HTTP
  handler and atomic file I/O (tested in `server.test.ts`, `auth.test.ts` and
  `api.test.ts`), and `main.ts` starts it. Node runs the TypeScript directly
  (erasable syntax, no dependencies), importing the rules from
  `src/lib/records.ts` and `src/lib/model.ts`. It reads `DATA_DIR`, optional
  `WEIGHT_DIR`, `APP_URL` (alias `APP_ORIGIN`), `BACKUP_DIR`, `BACKUP_KEEP`,
  `TZ` and `AUTH_REQUIRED` (default `true`; `false` only for dev/rollback),
  reports `{"status":"ok","version":"..."}` on `GET /api/health` (checks both
  `trainingsdaten.json` and `auth.db`, no data), serves
  `/api/v1/training` (alias `/data/trainingsdaten.json`), `/api/v1/weight`
  (alias `/data/gewichtsdaten.json`), `/api/v1/summary`, `/api/v1/openapi.json`
  (OpenAPI 3.1.0 generated from `log/openapi.ts`, the single source of truth
  for public route access levels `open`/`read`/`session`), read-only API keys
  (`fdash_` + 32 random bytes, SHA-256 stored in `api_keys`, max 30 per user,
  `last_used_at` throttled to 1×/min, regex-free `Authorization: Bearer`
  parsing where Bearer overrides cookies and invalid/revoked keys always return
  `401`, while valid read keys return `403` on `session` routes and
  `/api/internal/auth-check`), and backs Caddy's `forward_auth` on
  `/withings/*` via `/api/internal/auth-check` (browser session only, blocked
  externally with `404`). Training writes keep no state in memory: every batch
  reads the file inside the write lock and writes it atomically (temp file,
  fsync, rename, fsync of the directory) before answering. It never creates
  `trainingsdaten.json`. `vite.config.ts` mounts the same handler for
  `npm run dev`.
- Gym-safe `401` handling: `src/lib/auth.svelte.ts` tracks session and backup
  status; background refreshes, weight loads and sync loops never pop a modal
  overlay on `401` and never drop outbox records or drafts. During active
  `#training`, a `401` pauses retries immediately and shows a calm inline bar
  under the progress bar; re-signing-in resumes sync in order (UUID-idempotent)
  and resets expiry flags so a second expiry is handled cleanly as well.
  Signing out flushes or warns on unsent data/drafts (offering export) and
  clears IndexedDB and `localStorage` data caches once confirmed.
- The optional Withings service lives in `withings/` (compose profile
  `withings`): `withings.ts` holds the API calls and the conversion as
  testable functions, `server.ts` the OAuth pages, internal `GET /health`
  (container healthcheck, not routed by Caddy) and the 15-minute sync.
  Node runs the TypeScript directly, so it uses only erasable syntax and no
  dependencies. It writes `gewichtsdaten.json` to its own volume and never
  touches the Hermes data. Keep only measurements whose `attrib` surely
  belongs to the user (scale used by several people).
- Container hardening: all three containers run non-root (`uid 1000`) with
  `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, `tmpfs` and container
  healthchecks. The web image runs as `USER 1000:1000` listening on
  `CADDY_PORT` (default `8080`).
- Never commit real training data; `sample-data/` is fictional. The same goes
  for weight data, client IDs, secrets and the real callback URL.
- UI copy is bilingual: German (`de-CH`, "ss" instead of "ß") and English
  (`en-CH`) in typed dictionaries `src/lib/i18n/de.ts` and `en.ts` (no i18n
  library, `en` typed as `typeof de`, reactive state in `index.svelte.ts`,
  persisted per device in `localStorage` key `fitness-dash:lang`). Formats use
  `Intl` with `de-CH`/`en-CH`. Code and docs stay English.
- Charts are hand-written SVG (no chart library). Every chart has a table view.
- Offline: the device store keeps the last confirmed data file (the weight
  stays in localStorage). `public/sw.js` serves the app shell from a cache
  per release: the build (`precache` in `vite.config.ts`) writes the file
  list and a content hash into it, `install` caches everything before the
  worker takes over, and it never touches `/data/`, `/api/` or `/withings/`.
- Design follows the SG303 app standard, shape **Everyday, calm**, accent
  green (`light-dark(#1a7040, #45ba76)`), JetBrains Mono (`@fontsource-variable/jetbrains-mono`)
  and Lucide icons (`@lucide/svelte`, stroke 1.75). Tokens live in
  `src/styles/tokens.css`, imported before `src/app.css`; `data-theme` on
  `<html>` (set by `src/lib/theme.ts`) forces light or dark.

## Deviations from baseline

- app-standard, stack and processes: static Svelte 5 SPA served by Caddy plus separate `log` and optional `withings` Node containers instead of a single SvelteKit `adapter-node` container, because this isolates the internet-facing OAuth sync from the internal log writer and avoids a rewrite.
- app-standard, database (fixed): `trainingsdaten.json` and `gewichtsdaten.json` stay JSON files (`schema_version` 1) instead of moving into SQLite, because external readers (Hermes), device exports/imports and atomic file backups rely on them. Only auth state (`users`, `sessions`, `api_keys`) lives in `$DATA_DIR/auth.db` via `node:sqlite` (WAL, `foreign_keys = ON`, `user_version` migrations, `VACUUM INTO` backups).
- app-standard, security headers (fixed): `style-src 'self' 'unsafe-inline'` stays allowed for Svelte transitions and dynamic SVG styles; scripts, fonts and connections stay strictly `'self'`.
- app-standard, API keys (fixed): read-only keys only (no selectable `write` level), because no external program writes training data.
- app-standard, colours: the muscle map keeps its five-step green load ramp (`--load-1`..`--load-5`) and hatching (`--none-fill`) beyond the single `--accent`, because the body heatmap needs five distinguishable load steps.
- app-standard, language: the language choice is stored in `localStorage` (`fitness-dash:lang`) instead of a server-rendered cookie, because Caddy serves a static SPA shell for offline PWA use.
