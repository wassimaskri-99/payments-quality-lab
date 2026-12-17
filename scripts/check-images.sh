#!/usr/bin/env bash
# Deliverability of the images: build them, start the compose stack (profile kafka) and prove that each
# service is healthy, runs as a non-root user, answers, passes the smoke tests and stops cleanly (exit 0,
# so in-flight work is finished and coverage/offsets are written).
#
# Usage: scripts/check-images.sh
#   COMPOSE_PROJECT_NAME  compose project (default pql-images), so a stack you already run is never touched
#   COMPOSE_EXTRA_FILE    optional override file, e.g. other host ports when 3000/3100 are taken
#   API_URL / WORKER_URL  where the published ports answer (default http://127.0.0.1:3000 / :3100)
set -euo pipefail

project=${COMPOSE_PROJECT_NAME:-pql-images}
api_url=${API_URL:-http://127.0.0.1:3000}
worker_url=${WORKER_URL:-http://127.0.0.1:3100}
files=(-f docker-compose.yml)
[ -n "${COMPOSE_EXTRA_FILE:-}" ] && files+=(-f "$COMPOSE_EXTRA_FILE")
dc() { docker compose -p "$project" "${files[@]}" --profile kafka "$@"; }
services=(payments-api ledger-worker)

trap 'dc down -v >/dev/null 2>&1 || true' EXIT

dc build
dc up -d

for svc in "${services[@]}"; do
  container=$(dc ps -q "$svc")
  status=starting
  for _ in $(seq 1 60); do
    status=$(docker inspect -f '{{.State.Health.Status}}' "$container")
    [ "$status" = healthy ] && break
    sleep 2
  done
  [ "$status" = healthy ] || { echo "FAIL $svc is $status"; dc logs --tail 50 "$svc"; exit 1; }
  user=$(docker exec "$container" id -u)
  [ "$user" != 0 ] || { echo "FAIL $svc runs as root"; exit 1; }
  echo "ok   $svc healthy, uid $user"
done

curl -fsS "$api_url/ready" >/dev/null && echo "ok   payments-api /ready"
curl -fsS "$worker_url/health" >/dev/null && echo "ok   ledger-worker /health"
TARGET_URL=$api_url npx playwright test --project=smoke

dc stop "${services[@]}"
for svc in "${services[@]}"; do
  code=$(docker inspect -f '{{.State.ExitCode}}' "$(dc ps -aq "$svc")")
  [ "$code" = 0 ] || { echo "FAIL $svc stopped with exit code $code (killed before closing)"; exit 1; }
  echo "ok   $svc stopped cleanly (exit 0)"
done
