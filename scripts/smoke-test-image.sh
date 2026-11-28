#!/usr/bin/env bash
# Runs a built image against the fake Aurion (recorded, anonymised responses) and checks
# what a deployment relies on: the healthcheck, the REST API, the iCal feed, secrets kept
# out of the logs, a read-only filesystem and a clean shutdown.
#
#   docker build -t aurion-agenda-api:dev . && scripts/smoke-test-image.sh aurion-agenda-api:dev
#   CONTAINER_ENGINE=podman scripts/smoke-test-image.sh localhost/aurion-agenda-api:dev
#
# Needs pnpm dependencies installed (for the fake Aurion), curl and openssl.
set -euo pipefail

image=${1:?usage: $0 <image>}
engine=${CONTAINER_ENGINE:-docker}
name="aurion-smoke-$$"
fake_port=18080
api_port=13000
api="http://127.0.0.1:${api_port}"
token=$(openssl rand -hex 32)
fake_log=$(mktemp)

cleanup() {
  status=$?
  if [[ $status -ne 0 ]]; then
    echo "--- container logs" >&2
    "$engine" logs "$name" >&2 || true
    echo "--- fake Aurion log" >&2
    cat "$fake_log" >&2
  fi
  "$engine" rm -f "$name" >/dev/null 2>&1 || true
  if [[ -n ${fake_pid:-} ]]; then kill "$fake_pid" 2>/dev/null || true; fi
  rm -f "$fake_log"
  exit "$status"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}
pass() { echo "ok: $*"; }

wait_for() {
  local what=$1 check=$2
  for _ in $(seq 60); do
    if eval "$check" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  fail "timed out waiting for $what"
}

HOST=127.0.0.1 PORT=$fake_port pnpm -s fake-aurion >"$fake_log" 2>&1 &
fake_pid=$!
wait_for "the fake Aurion" "curl -sf -o /dev/null http://127.0.0.1:${fake_port}/faces/Login.xhtml"

# Same hardening as compose.yaml. Host networking so the container reaches the fake Aurion.
"$engine" run -d --name "$name" --network host \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  -e HOST=127.0.0.1 -e PORT="$api_port" \
  -e AURION_BASE_URL="http://127.0.0.1:${fake_port}" \
  -e AURION_USERNAME=jane.doe@student.junia.com \
  -e 'AURION_PASSWORD=c0rrect&horse=battery+staple%' \
  -e CALENDAR_TOKEN="$token" \
  "$image" >/dev/null

wait_for "a healthy container" \
  "[[ \$($engine inspect -f '{{.State.Health.Status}}' $name) == healthy ]]"
pass "the image healthcheck reports healthy"

[[ $(curl -sf "$api/health") == *'"status":"ok"'* ]] || fail "/health"
pass "/health"

# A fixed week of the recorded school year, so the check does not depend on today's date.
week=$(curl -sf "$api/v1/events?from=2026-11-16&to=2026-11-21")
[[ $week == *'"count":10'* ]] || fail "expected 10 events in the recorded week: $week"
pass "/v1/events logs in to Aurion and returns the recorded week"

headers=$(curl -sf -D - -o /dev/null "$api/cal/${token}.ics")
[[ ${headers,,} == *"content-type: text/calendar; charset=utf-8"* ]] || fail "feed content type"
[[ $(curl -sf "$api/cal/${token}.ics") == BEGIN:VCALENDAR* ]] || fail "feed body"
pass "the iCal feed"

[[ $(curl -s -o /dev/null -w '%{http_code}' "$api/cal/not-the-token-0000.ics") == 404 ]] ||
  fail "a wrong feed token should get a 404"
pass "a wrong feed token gets a 404"

"$engine" exec "$name" sh -c 'touch /app/x' 2>/dev/null && fail "the app can write to /app"
pass "the application files are read-only"

logs=$("$engine" logs "$name" 2>&1)
[[ $logs == *"/cal/[REDACTED]"* ]] || fail "feed requests should be logged, redacted"
[[ $logs != *"$token"* ]] || fail "the feed token appears in the logs"
[[ $logs != *"c0rrect"* ]] || fail "the password appears in the logs"
pass "no secret in the logs"

"$engine" stop -t 10 "$name" >/dev/null
[[ $("$engine" inspect -f '{{.State.ExitCode}}' "$name") == 0 ]] || fail "unclean shutdown"
[[ $("$engine" logs "$name" 2>&1) == *"SIGTERM received"* ]] || fail "SIGTERM not handled"
pass "stops cleanly on SIGTERM"

echo "Smoke test passed."
