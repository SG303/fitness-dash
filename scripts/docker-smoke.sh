#!/usr/bin/env bash
# Docker smoke test: builds the three images, starts them like compose.yaml does and
# checks one answer of each, directly or through Caddy. Uses a copy of the sample data
# and made-up Withings credentials; the network has no way out, so nothing is contacted.
set -euo pipefail
cd "$(dirname "$0")/.."

PREFIX="fitness-dash-smoke"
WEB="$PREFIX-web"
LOG="$PREFIX-log"
WITHINGS="$PREFIX-withings"
DATA="$(mktemp -d)"

remove_containers() {
	docker rm -f -v "$WEB" "$LOG" "$WITHINGS" >/dev/null 2>&1 || true
	docker network rm "$PREFIX" >/dev/null 2>&1 || true
}
cleanup() {
	remove_containers
	rm -rf "$DATA"
}
trap cleanup EXIT

# expect <container> <path on port 80> <text>: the answer is 200 and contains the text.
expect() {
	local body=""
	for _ in $(seq 1 30); do
		if body="$(docker exec "$WEB" wget -q -T 5 -O - "http://127.0.0.1$2" 2>&1)" && [[ "$body" == *"$3"* ]]; then
			echo "ok: $1 answers $2"
			return
		fi
		sleep 1
	done
	echo "FAIL: $2 does not answer with '$3', last answer: ${body:0:500}" >&2
	docker logs "$WEB" >&2 || true
	docker logs "$1" >&2 || true
	exit 1
}

docker build -t "$WEB:test" .
docker build -t "$LOG:test" -f log/Dockerfile .
docker build -t "$WITHINGS:test" -f withings/Dockerfile .

remove_containers
cp sample-data/trainingsdaten.json "$DATA/"
chmod 755 "$DATA" # the services run as other users
docker network create --internal "$PREFIX" >/dev/null

docker run -d --name "$LOG" --network "$PREFIX" --network-alias log --read-only \
	-e APP_ORIGIN=https://fitness.example.com -e DATA_DIR=/data \
	-v "$DATA:/data" "$LOG:test" >/dev/null
docker run -d --name "$WITHINGS" --network "$PREFIX" --network-alias withings --read-only \
	-e WITHINGS_CLIENT_ID=smoke -e WITHINGS_CLIENT_SECRET=smoke \
	-e WITHINGS_REDIRECT_URI=https://fitness.example.com/withings/callback \
	"$WITHINGS:test" >/dev/null
docker run -d --name "$WEB" --network "$PREFIX" --read-only --tmpfs /config --tmpfs /data \
	-v "$DATA:/srv/data:ro" "$WEB:test" >/dev/null

expect "$WEB" / '<div id="app">'
expect "$WEB" /data/trainingsdaten.json '"schema_version"'
expect "$LOG" /api/health '"status":"ok"'
expect "$WITHINGS" /withings/ 'Nicht verbunden.'
echo "Docker smoke test passed"
