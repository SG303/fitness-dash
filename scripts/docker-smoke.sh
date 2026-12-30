#!/usr/bin/env bash
# Docker smoke test: builds the three images, starts them with full container
# hardening (non-root web on 8080, read-only rootfs, cap_drop ALL,
# no-new-privileges), waits for every container to become healthy and checks
# responses through Caddy. Also checks the legacy default port 80 startup of
# the web image so rolling updates work before Compose switches to 8080.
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

docker build -t "$WEB:test" .
docker build -t "$LOG:test" -f log/Dockerfile .
docker build -t "$WITHINGS:test" -f withings/Dockerfile .

remove_containers
cp sample-data/trainingsdaten.json "$DATA/"
cp sample-data/gewichtsdaten.json "$WEIGHT/"
chmod 755 "$DATA" "$WEIGHT" # the services run as uid 1000
docker network create --internal "$PREFIX" >/dev/null

docker run -d --name "$LOG" --network "$PREFIX" --network-alias log \
	--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
	-e APP_URL=https://fitness.example.com -e DATA_DIR=/data -e WEIGHT_DIR=/weight \
	-v "$DATA:/data" -v "$WEIGHT:/weight:ro" "$LOG:test" >/dev/null

docker run -d --name "$WITHINGS" --network "$PREFIX" --network-alias withings \
	--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
	-e WITHINGS_CLIENT_ID=smoke -e WITHINGS_CLIENT_SECRET=smoke \
	-e WITHINGS_REDIRECT_URI=https://fitness.example.com/withings/callback \
	"$WITHINGS:test" >/dev/null

docker run -d --name "$WEB" --network "$PREFIX" \
	--user 1000:1000 -e CADDY_PORT=8080 \
	--read-only --tmpfs /tmp --tmpfs /config --tmpfs /data \
	--cap-drop ALL --security-opt no-new-privileges:true \
	"$WEB:test" >/dev/null

wait_healthy "$LOG"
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
expect "$WEB" 8080 /data/trainingsdaten.json '"schema_version"'
expect "$WEB" 8080 /data/gewichtsdaten.json '"measurements"'
expect_status "$WEB" 8080 /api/internal/auth-check 404
expect "$WEB" 8080 /withings/ 'Nicht verbunden.'

# Legacy compatibility mode: web started without CADDY_PORT (default :80) as on old Compose files.
docker run -d --name "$WEB_LEGACY" --network "$PREFIX" \
	--read-only --tmpfs /config --tmpfs /data \
	"$WEB:test" >/dev/null
wait_healthy "$WEB_LEGACY"
expect "$WEB_LEGACY" 80 /healthz 'ok'
expect "$WEB_LEGACY" 80 /api/health "\"version\":\"$VERSION\""

echo "Docker smoke test passed"
