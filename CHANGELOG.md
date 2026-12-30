# Changelog

All notable changes to this project are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.6.0] - 2026-12-30

### Added

- Schema migration `v2` (`app_meta` table) and mandatory verified pre-version
  backups (`pre-version-<old>-to-<new>-<stamp>`) before starting a new app
  version against an existing database (contains integrity-checked `auth.db`
  and validated `trainingsdaten.json`; aborts startup if the backup fails;
  same-version restarts do not create extra copies).

### Changed

- Built-in authentication is now required by default (`AUTH_REQUIRED=true` in
  `log/main.ts`, `log/server.ts`, `compose.yaml` and `.env.example`; explicit
  `AUTH_REQUIRED=false` remains supported for local development or rollback).
- Final `web` image hardening: `Dockerfile` now runs as `USER 1000:1000` with
  `ENV CADDY_PORT=8080`, `EXPOSE 8080` and healthcheck on `:8080`, and
  `Caddyfile` defaults to `:{$CADDY_PORT:8080}`.
- End-to-end Playwright suite and `scripts/docker-smoke.sh` run against the
  real default configuration (`AUTH_REQUIRED=true`, default non-root web image
  on port `8080`).

## [1.5.0] - 2026-12-30

### Added

- Read-only API keys (`fdash_` + 32 random bytes, SHA-256 hash stored in
  `auth.db`, shown once on creation, max 30 per user, `last_used_at` updated at
  most once per minute, immediate revocation) managed via
  `GET/POST /api/v1/auth/keys` and `DELETE /api/v1/auth/keys/:id` (browser
  session only).
- Versioned `/api/v1/` read endpoints and OpenAPI 3.1.0 specification:
  `GET /api/v1/training` (alias `/data/trainingsdaten.json`),
  `GET /api/v1/weight` (alias `/data/gewichtsdaten.json`),
  `GET /api/v1/summary` (compact training & weight overview built from the
  shared `src/lib/model.ts`), and `GET /api/v1/openapi.json` generated directly
  from the route registry (`log/openapi.ts`, single source of truth for route
  access levels `open`, `read`, `session`).
- Regex-free `Authorization: Bearer` parsing where Bearer tokens take strict
  precedence over session cookies: invalid, empty or revoked Bearer tokens
  always return `401` (even while `AUTH_REQUIRED=false`), and valid read-only
  keys return `403` on all `session`, write, backup and `/withings/*`
  (`forward_auth`) routes.
- Settings (`#mehr`) API keys section (bilingual DE/EN, one-time key reveal
  with copy button preserved across language switches, double-click submit
  protection and safe 320 px wrapping for long names).

## [1.4.0] - 2026-12-30

### Added

- Optional account and session authentication in `log/` (`AUTH_REQUIRED=false`
  by default in `1.4.0` for zero-downtime rollout): `$DATA_DIR/auth.db` via
  built-in `node:sqlite` (WAL, `foreign_keys = ON`, `user_version` migrations
  with mandatory pre-migration backup), one-time setup code in
  `$DATA_DIR/setup-code` (mode `0600`, path-only log, deleted after setup),
  `scrypt` password hashing, concurrency-safe rate limiting (5 attempts / 60 s
  per IP and username, counted before `scrypt`), `BEGIN IMMEDIATE` race checks,
  `HttpOnly` `SameSite=Lax` `fitness_dash_session` cookie (90-day server
  inactivity TTL), `Origin` validation on mutating routes, and server-side
  password reset CLI (`log/reset-password.ts`).
- Daily verified backups at `03:00` in `TZ` (default `Europe/Zurich`, with
  catch-up on start when > 24 h old) into `BACKUP_DIR` (keeping `BACKUP_KEEP`,
  default `14`): `VACUUM INTO` + `PRAGMA integrity_check` for `auth.db` and
  validated atomic copies of `trainingsdaten.json`, plus `GET /api/v1/backup/status`.
- Caddy `forward_auth` protecting `/withings/*` (browser session only via
  `/api/internal/auth-check`, blocked externally with `404`) and
  `Referrer-Policy: same-origin`.
- Account and Backup sections under Settings (`#mehr`), calm lock screen when
  `AUTH_REQUIRED=true`, gym-safe `401` handling (pauses retries, keeps all
  unsent records and active drafts, shows a calm inline bar under the workout
  progress bar without popping modals, handles repeated expiries cleanly,
  preserves unsaved `PlanEditor`/`WorkoutEdit` inputs across re-sign-in),
  double-click submit protection, and safe logout with unsent-data warning and
  local cache cleanup.

### Changed

- `GET /api/health` checks both `trainingsdaten.json` and `auth.db` (`SELECT 1`).
- `/data/trainingsdaten.json` and `/data/gewichtsdaten.json` send
  `Cache-Control: private, no-store` and require a session when
  `AUTH_REQUIRED=true`.
- `compose.yaml` mounts Caddy's `/config` and `/data` tmpfs with `uid=1000,gid=1000`
  and configures `BACKUP_DIR`, `BACKUP_KEEP`, `TZ` and `AUTH_REQUIRED`.

## [1.3.0] - 2026-12-30

### Added

- Bilingual UI in German (`de-CH`, Swiss spelling without "ß") and English
  (`en-CH`), typed without an i18n library (`src/lib/i18n/de.ts`, `en.ts`),
  including muscle group names and `Intl` number/date formatting. Switchable
  per device under Settings (`#mehr`).

### Changed

- Calm start page (`StartPage.svelte`): one large headline figure (weekly
  streak) with the primary workout start button directly below, compact
  secondary stats strip, and scannable rows that expand inline for next
  workout, 12-month calendar with day details and edits, and weekly volume &
  exercise progress, plus links to the muscle map and weight pages.
- Active workout (`#training`): compact focused header (`←`, plan name,
  start time and progress counter) with a thin progress bar underneath.

## [1.2.0] - 2026-12-30

### Added

- Shared SG303 navigation: bottom tab bar on phones (`Start`, `Muskeln`,
  `Gewicht` when available, `Pläne`, `Mehr`) and sticky sidebar on wide screens
  (≥ 900 px) with logo, version and theme toggle. Navigation hides during an
  active workout (`#training`, `Esc` returns on PC) and while editing a past
  workout.
- Settings page at `#mehr` gathering theme selection (`System`, `Hell`,
  `Dunkel`), JSON export/import, Withings link and data refresh.

### Changed

- Replaced Archivo with JetBrains Mono (`@fontsource-variable/jetbrains-mono`),
  adopted the shared SG303 graphite design tokens (`src/styles/tokens.css`,
  green accent, near-black/near-white primary buttons, Lucide icons) and
  harmonised the muscle map body figure colours with the graphite background
  while keeping the five green load steps.

## [1.1.0] - 2026-12-30

### Added

- Container healthchecks for all three images: `web` (`/healthz`), `log`
  (`/api/health`, via Node) and `withings` (internal `/health`, via Node).
- `log` serves `GET /data/trainingsdaten.json` and optional
  `GET /data/gewichtsdaten.json` (from `WEIGHT_DIR`) with `Cache-Control:
  private, no-cache`.
- `APP_URL` accepted as preferred alias alongside `APP_ORIGIN` in the log
  service.
- Non-root `1000:1000` user (`app`) and configurable `CADDY_PORT` (default
  `80`, `8080` in `compose.yaml`) in the web image, plus `/api/internal/*`
  blocked at Caddy.

### Changed

- Caddy proxies `/data/trainingsdaten.json` and `/data/gewichtsdaten.json`
  through the log service instead of mounting the data or weight directories
  directly.
- `GET /api/health` answers `{"status":"ok","version":"1.1.0"}` without
  exposing `revision` or other data.
- `compose.yaml` and `scripts/docker-smoke.sh` run all three containers
  hardened (`read_only`, `cap_drop: [ALL]`, `no-new-privileges`, `tmpfs`,
  non-root web on port 8080).

## [1.0.1] - 2026-12-29

### Changed

- Updated the libraries built into the app (Svelte 5.63.0, Archivo font 5.3.1)
  and the build tools. No change in behaviour intended.
- Releases also tag the three images with `<major.minor>` (for example `1.2`),
  which moves to the newest patch release. Merging a new version to `main`
  publishes it, after CI has started all three images once.

## [1.0.0] - 2026-12-10

### Added

- Log workouts in the app: "Training starten" on the start page opens the
  workout page (`#training`) with the values from last time; "Erledigt",
  "Auslassen", changes for all sets or per set, extra exercises for one
  workout, "Training beenden", and a prompt for workouts left open for hours.
- Logging works offline: every step is stored on the phone and sent when the
  connection is back; the start page shows unsent records, refused records,
  a server that lost data ("Server zurückgesetzt", with recovery) and storage
  the browser may clear.
- Correct past workouts in the day view: change an exercise, set start and
  end, or retract a workout.
- Plan editor (`#plaene`): exercises, order, names, set counts and plans.
- Export and import of everything on the phone, at the bottom of the start
  page next to the colour scheme switch.
- Releases publish the web, log and Withings images on GHCR
  (`ghcr.io/sg303/fitness-dash`, `-log`, `-withings`) with the version as tag.
- Log service (`log/`, a second container): the only writer of
  `trainingsdaten.json`. It takes records from the app on `/api/records`,
  writes them atomically and counts a `revision` up on every write;
  `/api/health` reports whether the data file is usable. Set `APP_ORIGIN`
  in `.env`. `npm run dev` runs it against a temporary copy of the data.

### Changed

- The service worker caches the complete app per release before it takes
  over, so an update cut off halfway never leaves a broken offline app.
- The colour scheme switch moved to the bottom of the start page.
- The next workout follows the plans in the data file (`plans`) in
  alphabetical order (A → B → C → A) instead of a fixed A/B rotation; without
  stored plans each plan is its latest workout, as before.
- Workouts still in progress or retracted no longer count in the stats, the
  rotation and the charts, and retracted entries disappear.

## [0.5.0] - 2026-11-22

### Added

- Muscle map: Rotary Torso, back extension and calf raise are assigned to
  their muscles.
- Short display names for exercises with long names (`EXERCISE_NAMES`).

### Fixed

- A corrected entry (`corrects_entry_id`) replaces the original instead of
  showing both.

## [0.4.0] - 2026-11-15

### Added

- Optional Withings service (`docker compose --profile withings`): connect a
  Withings account once on `/withings/`, then your weight is fetched every
  15 minutes into `gewichtsdaten.json`. Measurements the scale could not
  surely assign to you are left out.
- Weight page (`#gewicht`, linked from the start page) when the Withings
  service runs: each measurement as a dot, a trend line smoothed over about a
  week, and the workouts per week on the same time axis, for 4 or 12 weeks, a
  year or everything, with a table view. The start page shows the current
  trend and its change over four weeks.

## [0.3.0] - 2026-11-15

### Added

- Muscle map: a page of its own ("Muskelkarte" at the top of the start page)
  with a front and back figure coloured by sets per week and muscle group over
  the last 4, 8 or 12 weeks, details per muscle with the exercises behind the
  number, and a list of all muscle groups from least to most trained.
  Exercises that are not assigned to any muscle yet are named.
- The start page names the three least trained muscle groups of the last four
  weeks and links to the muscle map.

## [0.2.0] - 2026-11-15

### Added

- Each workout shows its duration, and the key figures show the average
  duration of the last eight workouts with a known duration.

## [0.1.0] - 2026-11-15

### Added

- Mobile-first dashboard for the training log that Hermes writes to
  `trainingsdaten.json`: activity calendar of training days, key figures
  (workouts this month, weekly streak, volume this week), the next workout
  with last weights and notes, weekly volume chart, and progress per exercise
  with records, stall hints and goal lines from notes.
- Container setup (Caddy) that serves the app and exposes only
  `trainingsdaten.json` from the mounted data directory, read-only.
- Installable as an app (web app manifest and icons; needs HTTPS, for example
  through Tailscale Serve).
- Works offline: the last loaded data stays on the device and the app shell
  is cached by a service worker.
- Switch between automatic, light and dark colour scheme.

### Changed

- New order below the calendar: key figures, next workout, then the last
  workout.
- The app is now called "Fitness-Dash" (headline, browser tab and installed
  app).

[Unreleased]: https://github.com/SG303/fitness-dash/compare/v1.6.0...HEAD
[1.6.0]: https://github.com/SG303/fitness-dash/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/SG303/fitness-dash/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/SG303/fitness-dash/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/SG303/fitness-dash/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/SG303/fitness-dash/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/SG303/fitness-dash/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/SG303/fitness-dash/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/SG303/fitness-dash/compare/v0.5.0...v1.0.0
[0.5.0]: https://github.com/SG303/fitness-dash/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/SG303/fitness-dash/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/SG303/fitness-dash/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/SG303/fitness-dash/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/SG303/fitness-dash/releases/tag/v0.1.0
