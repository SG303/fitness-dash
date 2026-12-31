<p align="center"><img src="public/icon.svg" alt="fitness-dash logo" width="160"></p>
<h1 align="center">fitness-dash</h1>
<p align="center"><b>A small, mobile-first dashboard for a personal gym log</b></p>

![fitness-dash start page with the weekly streak, the next workout and the overview rows (sample data)](assets/screenshot.png)

<p align="center"><sub>The user interface is available in German (de-CH) and English, switchable per device under Settings.</sub></p>

> [!NOTE]
> Personal project, built with AI coding agents under my supervision. Review the code carefully before you use it.

## Table of Contents

- [Overview](#overview)
- [Run it](#run-it)
- [Develop](#develop)
- [Data format](#data-format)
- [Credits](#credits)
- [Status](#status)

## Overview

A small, mobile-first dashboard for a personal gym log. It reads
`trainingsdaten.json`, which its log service writes (the history before it
came from a Hermes agent and is taken over unchanged), and shows:

- a calendar of training days for the last 12 months, with the details of each workout,
- the duration of each workout, if its start and end are known,
- workouts this month, weeks in a row with two workouts, volume this week, and
  the average duration of the last eight workouts with a known duration,
- the next workout (the plans rotate in alphabetical order: A, B, C, A …) with
  the last weights and notes per exercise, and a button to start it,
- logging a workout in the app, also without signal (see [Logging](#logging)),
- volume per week (weight × reps of all sets) for the last 12 weeks,
- progress per exercise: heaviest weight per workout (longest hold for timed
  exercises), new records, a hint when an exercise has not improved for four
  workouts, and a goal line when a note names a weight ("Nächstes Mal 20 kg").
- a muscle map on its own page (`#muskelkarte`, so it can be bookmarked):
  front and back figure coloured by sets per week and muscle group over the
  last 4, 8 or 12 weeks, details per muscle, and a list of all groups from
  least to most trained. The start page names the three least trained groups
  of the last four weeks.
- with the optional Withings service: body weight on its own page
  (`#gewicht`): every measurement as a dot, a smoothed trend line and the
  workouts per week on the same time axis, for 4 or 12 weeks, a year or the
  whole history. The start page shows the current trend and its change over
  four weeks.

All training stats are computed in the browser from the JSON file; account,
session and backup metadata live in a small SQLite file (`auth.db`, via built-in
`node:sqlite`) owned by the log service. Two small services run next to the
app: the log service, the only writer of the training file, and the optional
Withings service below, which fetches body weight.

## Run it

Requires Docker with Compose.

```sh
cp .env.example .env    # set DATA_DIR, PORT and APP_URL
docker compose up -d --build
```

Two containers start: Caddy serves the static app shell and proxies `/api/*`
and `/data/*` to the log service (`log/`), which is the only reader and writer
of `trainingsdaten.json` (and reads optional `gewichtsdaten.json` from
`WEIGHT_DIR`). The log service sits on an internal network and has no port of
its own, and Caddy has no mount to the data or weight directories. The data
directory must belong to uid 1000 and must already contain
`trainingsdaten.json` (for a fresh start, copy `sample-data/trainingsdaten.json`):
the log service never creates the file and reports itself unhealthy while it
is missing or broken. All three containers run non-root (`uid 1000`) with
`read_only`, `cap_drop: [ALL]`, `no-new-privileges` and container healthchecks
(the web image runs as `USER 1000:1000` on internal port `8080`).

`APP_URL` (or `APP_ORIGIN`) is the exact origin the app is opened from (for
example `https://fitness.example.com`); the log service does not start without
it and refuses changes from a browser origin that matches neither it nor the
host of the request.

The dashboard listens on all interfaces on `PORT` (default 8090). Built-in
login is enabled by default (`AUTH_REQUIRED=true`): all data, write, backup and
`/withings/*` routes require either a browser session or (on read routes) a
read-only API key. Never expose the container port directly on an untrusted
network; in production, keep [Tailnet-only access](#tailnet-only-access) in
place in addition to login.

### Account & login

- **First setup:** While no user exists in `auth.db`, the log service writes a
  one-time setup code to `$DATA_DIR/setup-code` (mode `0600`) and logs only its
  path (never the code). Open the dashboard, enter the code with a username and
  password (at least 10 characters), and the file is deleted immediately after
  setup.
- **Sessions & Withings:** Sign-in sets an `HttpOnly`, `SameSite=Lax` cookie
  (`fitness_dash_session`, 90-day server inactivity expiry) and Caddy guards
  `/withings/*` (including `/withings/callback`) through `forward_auth` against
  `/api/internal/auth-check`.
- **API keys (read-only):** Under Settings (`#mehr`), signed-in users can
  create up to 30 read-only API keys (`fdash_…`, shown once, only SHA-256
  stored in `auth.db`, revocable immediately). Programs send
  `Authorization: Bearer <key>` to read `/api/v1/training` (alias
  `/data/trainingsdaten.json`), `/api/v1/weight` (alias
  `/data/gewichtsdaten.json`), `/api/v1/summary` and `/api/v1/openapi.json`.
  Read-only keys cannot write records, manage the account or access
  `/withings/*` (`403`); invalid or revoked Bearer headers always return `401`.
- **Password reset:** On the server, reset a forgotten password and sign out
  all active sessions with:

  ```sh
  docker compose exec log node log/reset-password.ts
  ```

### Log service & backups

- `GET /api/health`: 200 with `{"status":"ok","version":"..."}` when both
  `trainingsdaten.json` and `auth.db` are healthy, else 503 (used as the
  container healthcheck; never exposes data).
- `GET /api/v1/training` (alias `/data/trainingsdaten.json`) and
  `GET /api/v1/weight` (alias `/data/gewichtsdaten.json`): serve the training
  file from `DATA_DIR` and the optional weight file from `WEIGHT_DIR` with
  `Cache-Control: private, no-store` (session or read-only Bearer key when
  `AUTH_REQUIRED=true`; 404 when missing).
- `GET /api/v1/summary`: compact JSON summary (streak, monthly workouts, weekly
  volume, average duration, last workout, next plan and optional weight trend)
  for external tools such as Hermes or dashboards.
- `GET /api/v1/openapi.json`: OpenAPI 3.1.0 specification generated directly from
  the service's route registry (`log/openapi.ts`).
- `POST /api/records` (alias `POST /api/v1/records`): a batch
  `{ "base_revision", "recovery"?, "records" }` of at most 100 records and
  256 KB; the records and their rules are in `src/lib/records.ts`. The answer
  lists `accepted`, `duplicate` or `rejected` per record, with the new file and
  its `revision`. When the file on disk has a lower `revision` than
  `base_revision`, the server was restored from a backup and answers 409
  without writing.
- **Daily & pre-upgrade backups:** Every day at `03:00` in `TZ` (default
  `Europe/Zurich`, plus a catch-up run on start if the latest snapshot is older
  than 24 h), the log service creates a timestamped snapshot in `BACKUP_DIR`
  (default `/data/backups`) containing an integrity-checked `auth.db`
  (`VACUUM INTO` + `PRAGMA integrity_check`) and a validated copy of
  `trainingsdaten.json`, keeping the latest `BACKUP_KEEP` (default `14`) daily
  snapshots. Pending database migrations and startups on a new app version
  always write a verified backup first (`pre-migration-*` / `pre-version-*`)
  and abort startup if it fails. Settings (`#mehr`) show the last backup
  timestamp and status. Not included in these backups: the separate Withings
  volume (`gewichtsdaten.json` and OAuth tokens in `withings-state`) and `.env`.

Every write to `trainingsdaten.json` goes to a temp file next to the data file,
is synced to disk and renamed over it, so backups always see a complete file.

To restore from a snapshot in `BACKUP_DIR`:

1. Stop the log service: `docker compose stop log`.
2. Copy `trainingsdaten.json` (verify valid JSON with `schema_version` 1) and
   `auth.db` from the chosen `backup-*` folder into `DATA_DIR` (removing any
   stale `auth.db-wal` and `auth.db-shm` files).
3. Start the log service: `docker compose start log`. If `trainingsdaten.json`
   is older than what a phone already confirmed, the app notices the restore and
   offers to send what is missing.

### Tailnet-only access

Even with built-in login enabled, the app is designed for private use and must
only be reachable from your tailnet, enforced at the reverse proxy in front of
Caddy. With Traefik:

- An IP allowlist middleware with `100.64.0.0/10` and `fd7a:115c:a1e0::/48`
  on every router that targets the web service (HTTPS and any plain-HTTP
  router that does more than redirect), covering all paths (`/`, `/data/*`,
  `/api/*`, `/withings/*`).
- No `ipStrategy` on the allowlist, so it checks the TCP remote address and
  never `X-Forwarded-For`; check first that Traefik sees the real client IPs.
- `exposedByDefault=false`, or labels that define only these routers.
- No WAN port forwarded to 80/443 (an ISP CGNAT address in `100.64.0.0/10`
  would otherwise pass).
- No published host port on the web container; the log service stays on its
  internal network.

Acceptance tests from a LAN device that is not on the tailnet; each must fail
to reach the app:

```sh
curl -sv https://fitness.example.com/                                   # plain
curl -sv -H 'X-Forwarded-For: 100.64.0.1' https://fitness.example.com/   # forged header
curl -sv -6 https://fitness.example.com/                                # over IPv6
curl -sv http://fitness.example.com/api/health                          # plain HTTP on :80
curl -sv -H 'Host: anything.example.com' http://<host-ip>/              # arbitrary Host
```

Residual risk: other containers on the proxy network can reach Caddy
directly. The log service's Origin check stops browsers, not such clients.

### Images

Each release publishes the images `ghcr.io/sg303/fitness-dash` (web),
`ghcr.io/sg303/fitness-dash-log` and `ghcr.io/sg303/fitness-dash-withings`
for linux/amd64, tagged with the version (for example `1.2.3`) and with
`<major.minor>` (`1.2`), which moves to the newest patch release. There is no
`latest` tag. Web and log service belong together: update them to the same
version.

A release happens when a new `version` in `package.json` is merged to `main`:
CI tests the app, starts the images, publishes them and then creates the tag
and the GitHub release.

### Install as an app

Browsers install web apps only over HTTPS. Inside a tailnet, Tailscale Serve
provides HTTPS with a valid certificate:

```sh
sudo tailscale serve --bg --https=8443 http://127.0.0.1:8090
```

Then open `https://<machine>.<tailnet>.ts.net:8443` on the phone (with
Tailscale running) and choose "Install app" in Chrome, or "Add to Home Screen"
in Safari. Switching back to the app reloads the data.

The app keeps the last loaded data on the device and, over HTTPS, caches
itself with a service worker, so it also opens without a connection. The colour scheme follows the device or can be set to light or dark. Remove the proxy with
`sudo tailscale serve --https=8443 off`.

### Logging

Logging switches on once the app has reached the log service on this
address; on a deployment without it, the app only reads.

- "Start workout A" (or B, C …) on the start page starts the next plan. The
  workout is its own page (`#training`): every exercise shows the values from last time,
  "Done" takes them, "Adjust" changes them for all sets or per set,
  "Skip" logs a skip. Exercises can be done in any order, and an extra
  exercise can be added for this workout only; the plan stays as it is.
- Every step is saved on the phone first and then sent. Without signal the
  records wait; the start page shows how many are not sent yet, and they go
  out when the connection is back (while the app is open).
- "End workout" ends the workout. A workout open for more than four
  hours asks on the next open whether to end it, at the time of the last
  logged exercise.
- In the day view, "Edit" corrects an exercise, sets start and end, or
  retracts a workout logged by mistake. Nothing is deleted: a correction is a
  new entry that replaces the old one.
- "Plans" (`#plaene`) adds, removes, reorders and renames exercises, sets the
  number of sets, and adds or removes plans. A new exercise is measured in
  reps and weight, reps only or time; this cannot change later. Until it is
  added to `EXERCISE_MUSCLES`, the muscle map lists it as not assigned.
- "Export" under "More" (`#mehr`, "Settings" on PC) saves a valid
  `trainingsdaten.json` with everything the phone knows; records the server
  refused and an open workout go into a `device_backup` section, which
  "Import" restores on a phone. The export is an archive and a way back
  onto a phone; restore the server from the host backups instead.
- Warnings that need attention stay visible: records the server refused,
  "Server restored" (the server has an older file than the phone, for
  example after a restore; the app offers to send what is missing), and
  storage the browser may clear (install the app to keep it).

### Weight from Withings (optional)

A small extra container fetches your weight from a Withings scale every 15
minutes and writes it to `gewichtsdaten.json`, separate from the training
data. Without it, the dashboard works as before.

1. Create an app in the [Withings developer portal](https://developer.withings.com/)
   and register the callback URL of your dashboard, for example
   `https://<machine>.<tailnet>.ts.net:8443/withings/callback`.
2. Put its client ID and secret and exactly that callback URL into `.env`
   (see `.env.example`).
3. Start both containers:

   ```sh
   docker compose --profile withings up -d --build
   ```

4. Open `/withings/` on the dashboard, choose "Mit Withings verbinden" and
   allow access. The page then shows the last sync and how many measurements
   were taken over.

Only measurements that Withings surely attributes to your profile count:
those the scale assigned to you and those you entered yourself. Measurements
the scale could not assign to one person are left out until you assign them
to yourself in the Withings app. The tokens stay in the `withings-state`
volume; the Withings container has its own internal `/health` healthcheck, and
the log service serves `gewichtsdaten.json` read-only from the shared weight
volume.

The trend uses the first measurement of each day and smooths it with a
half-life of seven days, weighted by the time between measurements; after more
than four weeks without a measurement it starts anew. Weeks before the first
logged workout have no workout count.

## Develop

```sh
npm ci
npm run dev             # http://<host>:5173 with a temp copy of sample-data/trainingsdaten.json
AUTH_REQUIRED=false npm run dev     # without login
DATA_DIR=/path/to/dir npm run dev   # with real data
WEIGHT_DIR=/path/to/dir npm run dev # with a real gewichtsdaten.json
npm test && npm run lint && npm run typecheck && npm run build
npx playwright install chromium   # once
npm run test:e2e        # end-to-end tests against the built app
./scripts/docker-smoke.sh   # builds and starts the three images
```

`sample-data/` holds fictional data in the same format, for training and weight.
The dev server answers `/api/*` with the log service's handler against a
temporary copy of the training file, so logged records show up on reload and
the original stays untouched. It requires a login like the container: its
one-time setup code is in `fitness-dash-*/setup-code` in the system temp
directory, and the account lasts until the dev server stops.

## Data format

The app reads `schema_version` 1 of `trainingsdaten.json`:

- `performance_entries[]`: one entry per exercise and workout, with
  `entry_type` `reported_performance` or `reported_skip`, `workout_date`,
  `session_id`, `plan`, `exercise_id`, `exercise_name`, `plan_position` and
  `sets[]` (`reps`, `weight_kg`, `duration_seconds`, `side`).
- `sessions{}`: workout date, plan, status and `duration_seconds` per session
  (null when the start or end was not reported; such workouts are left out of
  the average).
- `exercise_comments{}`: the current note per exercise.
- `plans{}` (optional): per plan key (`A` … `Z`) the ordered `exercises[]`
  with `exercise_id`, display `name` (null keeps the default name),
  `measurement` (`reps_weight`, `reps` or `duration`) and default `sets`,
  plus `removed` and `updated_at`. Without it, each plan is the latest
  workout of that plan.
- `revision` (optional): counts the writes to the file.

A correction is a new entry with `corrects_entry_id` set to the entry it
replaces; an entry of type `retracted` removes it. Sessions with status
`in_progress` or `retracted` do not count as workouts.

Entries without a `workout_date` are ignored. Weights are used as reported.

`gewichtsdaten.json` (written by the Withings service, `schema_version` 1)
holds `updated_at` (last successful sync), `timezone` and `measurements[]`
with `measured_at`, the local `date` and `weight_kg`, oldest first.

### Muscle map

The file does not say which muscles an exercise trains. That lives in the
table `EXERCISE_MUSCLES` at the top of `src/lib/model.ts`, keyed by
`exercise_id`, with main and secondary muscles. A set counts 1 for a main
muscle and 0.5 for a secondary one; sets reported per side count once; skipped
entries do not count. The period is the last 4, 8 or 12 × 7 days up to today.

When a logged exercise is not in the table, the muscle map names it
as not assigned and leaves it out of the numbers. Add a line to the table to
include it.

## Credits

The body figure of the muscle map uses path data from
[react-native-body-highlighter](https://github.com/HichamELBSI/react-native-body-highlighter)
by ELABBASSI Hicham, MIT License. The full notice is in
`src/lib/body-art.ts`.

## Status

Personal project, built with AI coding agents under my supervision. There is
no support and no stability guarantee; review the code carefully before you
rely on it. See [LICENSE](LICENSE) for the warranty terms.
