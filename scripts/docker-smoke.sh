#!/usr/bin/env bash
# Docker smoke test: builds the three images, starts them with full container
# hardening (non-root web on 8080, read-only rootfs, cap_drop ALL,
# no-new-privileges), tests both AUTH_REQUIRED=false (1.4.0 default) and
# AUTH_REQUIRED=true (login wall, Caddy forward_auth on /withings/*, persistence
# of auth.db + backups across log container restarts), plus legacy port 80 startup.
set -euo pipefail
cd "$(dirname "$0")/.."

PREFIX="fitness-dash-smoke"
WEB="$PREFIX-web"
WEB_LEGACY="$PREFIX-web-legacy"
LOG="$PREFIX-log"
WITHINGS="$PREFIX-withings"
DATA="$(mktemp -d)"
WEIGHT="$(mktemp -d)"
VERSION="$(node -p "JSON.parse(require('node:fs').readFileSync('package.json','utf8')).version")"

remove_containers() {
	docker rm -f -v "$WEB" "$WEB_LEGACY" "$LOG" "$WITHINGS" >/dev/null 2>&1 || true
	docker network rm "$PREFIX" >/dev/null 2>&1 || true
}
cleanup() {
	remove_containers
	# Clean container-owned (uid 1000) files in $DATA before host rm -rf (e.g. uid 1001 on CI runners).
	if [[ -d "$DATA" ]] && docker image inspect "$LOG:test" >/dev/null 2>&1; then
		docker run --rm -v "$DATA:/data" "$LOG:test" sh -c 'rm -rf /data/* /data/.[!.]* /data/..?*' >/dev/null 2>&1 || true
	fi
	rm -rf "$DATA" "$WEIGHT"
}
trap cleanup EXIT

wait_healthy() {
	local container="$1"
	local status=""
	for _ in $(seq 1 45); do
		status="$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || echo "missing")"
		if [[ "$status" == "healthy" ]]; then
			echo "ok: $container is healthy"
			return
		fi
		sleep 1
	done
	echo "FAIL: $container did not become healthy (status: $status)" >&2
	docker logs "$container" >&2 || true
	exit 1
}

# expect <container> <port> <path> <text>: 200 response containing the text.
expect() {
	local target="$1" port="$2" path="$3" needle="$4"
	local body=""
	for _ in $(seq 1 15); do
		if body="$(docker exec "$target" wget -q -T 5 -O - "http://127.0.0.1:$port$path" 2>&1)" && [[ "$body" == *"$needle"* ]]; then
			echo "ok: $target:$port answers $path"
			return
		fi
		sleep 1
	done
	echo "FAIL: $target:$port $path does not answer with '$needle', last answer: ${body:0:500}" >&2
	docker logs "$target" >&2 || true
	docker logs "$LOG" >&2 || true
	exit 1
}

expect_status() {
	local target="$1" port="$2" path="$3" code="$4"
	local out=""
	out="$(docker exec "$target" wget -S -T 5 -O /dev/null "http://127.0.0.1:$port$path" 2>&1 || true)"
	if [[ "$out" == *"HTTP/1.1 $code"* ]]; then
		echo "ok: $target:$port answers $code on $path"
		return
	fi
	echo "FAIL: expected $code on $path, got: ${out:0:500}" >&2
	exit 1
}

start_log() {
	local auth_required="$1"
	docker rm -f "$LOG" >/dev/null 2>&1 || true
	docker run -d --name "$LOG" --network "$PREFIX" --network-alias log \
		--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
		-e APP_URL=http://127.0.0.1:8080 -e DATA_DIR=/data -e WEIGHT_DIR=/weight \
		-e BACKUP_DIR=/data/backups -e BACKUP_KEEP=14 -e TZ=Europe/Zurich \
		-e AUTH_REQUIRED="$auth_required" \
		-v "$DATA:/data" -v "$WEIGHT:/weight:ro" "$LOG:test" >/dev/null
	wait_healthy "$LOG"
}

docker build -t "$WEB:test" .
docker build -t "$LOG:test" -f log/Dockerfile .
docker build -t "$WITHINGS:test" -f withings/Dockerfile .

remove_containers
cp sample-data/trainingsdaten.json "$DATA/"
cp sample-data/gewichtsdaten.json "$WEIGHT/"
chmod 777 "$DATA"
chmod 755 "$WEIGHT"
docker network create --internal "$PREFIX" >/dev/null

# 1. Default mode (AUTH_REQUIRED=false)
start_log "false"

docker run -d --name "$WITHINGS" --network "$PREFIX" --network-alias withings \
	--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
	-e WITHINGS_CLIENT_ID=smoke -e WITHINGS_CLIENT_SECRET=smoke \
	-e WITHINGS_REDIRECT_URI=https://fitness.example.com/withings/callback \
	"$WITHINGS:test" >/dev/null

docker run -d --name "$WEB" --network "$PREFIX" \
	--user 1000:1000 -e CADDY_PORT=8080 \
	--read-only --tmpfs /tmp --tmpfs /config:uid=1000,gid=1000 --tmpfs /data:uid=1000,gid=1000 \
	--cap-drop ALL --security-opt no-new-privileges:true \
	"$WEB:test" >/dev/null

wait_healthy "$WITHINGS"
wait_healthy "$WEB"

expect "$WEB" 8080 / '<div id="app">'
expect "$WEB" 8080 /healthz 'ok'
health_body="$(docker exec "$WEB" wget -q -T 5 -O - http://127.0.0.1:8080/api/health)"
if [[ "$health_body" != *"\"status\":\"ok\""* || "$health_body" != *"\"version\":\"$VERSION\""* || "$health_body" == *"revision"* ]]; then
	echo "FAIL: unexpected /api/health body: $health_body" >&2
	exit 1
fi
echo "ok: /api/health returns status ok and version $VERSION without revision"
expect "$WEB" 8080 /api/v1/auth/session '"authRequired":false'
expect "$WEB" 8080 /api/v1/backup/status '"ok":true'
expect "$WEB" 8080 /data/trainingsdaten.json '"schema_version"'
expect "$WEB" 8080 /data/gewichtsdaten.json '"measurements"'
expect_status "$WEB" 8080 /api/internal/auth-check 404
expect "$WEB" 8080 /withings/ 'Nicht verbunden.'

# Verify setup-code was created (mode 0600) and never leaked into container logs.
setup_mode="$(docker exec "$LOG" stat -c '%a' /data/setup-code 2>/dev/null || true)"
if [[ "$setup_mode" != "600" ]]; then
	echo "FAIL: /data/setup-code missing or wrong mode (got '$setup_mode', expected '600')" >&2
	exit 1
fi
SETUP_CODE="$(docker exec "$LOG" sh -c "tr -d '\r\n' </data/setup-code")"
if docker logs "$LOG" 2>&1 | grep -Fq "$SETUP_CODE"; then
	echo "FAIL: setup-code leaked into log output!" >&2
	exit 1
fi
echo "ok: setup-code created (mode 600) and never logged"

# 2. Protected mode (AUTH_REQUIRED=true): data, backup and /withings/* via Caddy forward_auth return 401.
start_log "true"

expect "$WEB" 8080 /api/health "\"version\":\"$VERSION\""
expect "$WEB" 8080 /api/v1/auth/session '"authRequired":true'
expect_status "$WEB" 8080 /api/internal/auth-check 404
expect_status "$WEB" 8080 /data/trainingsdaten.json 401
expect_status "$WEB" 8080 /data/gewichtsdaten.json 401
expect_status "$WEB" 8080 /api/v1/backup/status 401
expect_status "$WEB" 8080 /withings/ 401

# Run setup through Caddy, verify authenticated access to /data/*, /api/v1/backup/status and /withings/*,
# then restart log container and prove auth.db + session + backups survive restart.
COOKIE="$(docker exec -e SETUP_CODE="$SETUP_CODE" "$LOG" node -e '
(async () => {
  const res = await fetch("http://fitness-dash-smoke-web:8080/api/v1/auth/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:8080" },
    body: JSON.stringify({ code: process.env.SETUP_CODE, username: "smoke", password: "smoke-password-1234" }),
  });
  if (res.status !== 201) { console.error("setup failed", res.status, await res.text()); process.exit(1); }
  const setCookie = res.headers.get("set-cookie") || "";
  const m = /fitness_dash_session=([^;]+)/.exec(setCookie);
  if (!m) { console.error("no session cookie"); process.exit(1); }
  process.stdout.write("fitness_dash_session=" + m[1]);
})();
')"
echo "ok: setup through Caddy issued session cookie"

if docker exec "$LOG" test -e /data/setup-code; then
	echo "FAIL: setup-code was not deleted after setup" >&2
	exit 1
fi
echo "ok: setup-code deleted after setup"

# Restart log container and verify session, data, backup and /withings/* through Caddy forward_auth still work.
start_log "true"

docker exec -e COOKIE="$COOKIE" "$LOG" node -e '
(async () => {
  const h = { Cookie: process.env.COOKIE };
  for (const [path, needle] of [
    ["/data/trainingsdaten.json", "schema_version"],
    ["/data/gewichtsdaten.json", "measurements"],
    ["/api/v1/backup/status", "\"ok\":true"],
    ["/withings/", "Nicht verbunden."],
  ]) {
    const res = await fetch("http://fitness-dash-smoke-web:8080" + path, { headers: h });
    const text = await res.text();
    if (res.status !== 200 || !text.includes(needle)) {
      console.error("FAIL after restart", path, res.status, text.slice(0, 200));
      process.exit(1);
    }
  }
})();
'
echo "ok: auth.db, session, backups and Caddy forward_auth (/withings/*) survived restart"

# Create a read-only API key through Caddy, verify /api/v1/* read access, 403 on write & /withings/*, and immediate revoke.
docker exec -e COOKIE="$COOKIE" "$LOG" node -e '
(async () => {
  const base = "http://fitness-dash-smoke-web:8080";
  const createdRes = await fetch(base + "/api/v1/auth/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:8080", Cookie: process.env.COOKIE },
    body: JSON.stringify({ name: "smoke-reader" }),
  });
  if (createdRes.status !== 201) { console.error("key create failed", createdRes.status, await createdRes.text()); process.exit(1); }
  const { id, key } = await createdRes.json();
  if (!key || !key.startsWith("fdash_")) { console.error("unexpected key format"); process.exit(1); }

  const bearer = { Authorization: "Bearer " + key };
  for (const [path, needle] of [
    ["/api/v1/summary", "\"weekStreak\""],
    ["/api/v1/training", "\"schema_version\""],
    ["/api/v1/weight", "\"measurements\""],
    ["/api/v1/openapi.json", "\"openapi\":\"3.1.0\""],
  ]) {
    const res = await fetch(base + path, { headers: bearer });
    const text = await res.text();
    if (res.status !== 200 || !text.includes(needle)) {
      console.error("FAIL read key on", path, res.status, text.slice(0, 200));
      process.exit(1);
    }
  }

  // Read-only key must be refused with 403 on /withings/* (via Caddy forward_auth) and POST /api/v1/records.
  const withingsRes = await fetch(base + "/withings/", { headers: bearer });
  if (withingsRes.status !== 403) { console.error("expected 403 on /withings/ with read key, got", withingsRes.status); process.exit(1); }

  const writeRes = await fetch(base + "/api/v1/records", {
    method: "POST",
    headers: { ...bearer, "Content-Type": "application/json" },
    body: JSON.stringify({ base_revision: 0, records: [] }),
  });
  if (writeRes.status !== 403) { console.error("expected 403 on POST /api/v1/records with read key, got", writeRes.status); process.exit(1); }

  // Revoke key and verify immediate 401.
  const delRes = await fetch(base + "/api/v1/auth/keys/" + id, {
    method: "DELETE",
    headers: { Origin: "http://127.0.0.1:8080", Cookie: process.env.COOKIE },
  });
  if (delRes.status !== 200) { console.error("key revoke failed", delRes.status); process.exit(1); }

  const revokedRes = await fetch(base + "/api/v1/summary", { headers: bearer });
  if (revokedRes.status !== 401) { console.error("expected 401 after revoke, got", revokedRes.status); process.exit(1); }
})();
'
echo "ok: read-only API key works on /api/v1/*, gets 403 on /withings/* and writes, and revokes immediately"

# 3. Legacy compatibility mode: web started without CADDY_PORT (default :80) as on old Compose files.
docker run -d --name "$WEB_LEGACY" --network "$PREFIX" \
	--read-only --tmpfs /config --tmpfs /data \
	"$WEB:test" >/dev/null
wait_healthy "$WEB_LEGACY"
expect "$WEB_LEGACY" 80 /healthz 'ok'
expect "$WEB_LEGACY" 80 /api/health "\"version\":\"$VERSION\""

echo "Docker smoke test passed"
