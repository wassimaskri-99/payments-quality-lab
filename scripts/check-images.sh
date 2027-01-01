#!/usr/bin/env bash
# Deliverability of the images: build them, start the compose stack (profiles kafka + db, PERSISTENCE=postgres)
# and prove that each service is healthy, runs as a non-root user, answers, passes the smoke, Postman and
# Karate tests, keeps its data across a restart and stops cleanly (exit 0, so in-flight work is finished and
# coverage/offsets are written). Passwords are generated for this run; your .env is not used.
#
# Usage: scripts/check-images.sh
#   PQL_IMAGES_PROJECT    compose project (default pql-images); refused if it already has containers or volumes,
#                         because this script deletes both at the end. COMPOSE_PROJECT_NAME is ignored on purpose
#   COMPOSE_EXTRA_FILE    optional override file, e.g. other host ports when 3000/3100 are taken
#   POSTGRES_PORT         host port of PostgreSQL (default 55432: 5432 is often taken)
#   API_URL / WORKER_URL  where the published ports answer (default http://127.0.0.1:3000 / :3100)
set -euo pipefail
. scripts/person.sh
. scripts/high-limits.sh

project=${PQL_IMAGES_PROJECT:-pql-images}
api_url=${API_URL:-http://127.0.0.1:3000}
worker_url=${WORKER_URL:-http://127.0.0.1:3100}
files=(-f docker-compose.yml)
[ -n "${COMPOSE_EXTRA_FILE:-}" ] && files+=(-f "$COMPOSE_EXTRA_FILE")
label=label=com.docker.compose.project=$project
if [ -n "$(docker ps -aq --filter "$label")$(docker volume ls -q --filter "$label")" ]; then
  echo "FAIL compose project $project already exists: remove it, or choose another PQL_IMAGES_PROJECT"; exit 1
fi
work=$(mktemp -d)
mkdir "$work/backups"
for name in POSTGRES PAYMENTS_MIGRATOR PAYMENTS_APP LEDGER_MIGRATOR LEDGER_APP; do
  echo "${name}_PASSWORD=$(openssl rand -hex 24)"
done >"$work/env"
export TEST_HOOKS=1 TEST_SESSIONS=1 # Postman and Karate cut the event bus of the API; Karate needs an admin
export PERSISTENCE=postgres API_KAFKA_BROKERS=redpanda:29092 POSTGRES_PORT=${POSTGRES_PORT:-55432}
export BACKUP_DIR=$work/backups BACKUP_UID=$(id -u) BACKUP_GID=$(id -g)
dc() { docker compose -p "$project" --env-file "$work/env" "${files[@]}" --profile kafka --profile db "$@"; }
services=(payments-api ledger-worker db-backup)

trap 'dc down -v >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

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

code=$(curl -s -o /dev/null -w '%{http_code}' "$api_url/ready")
[ "$code" = 503 ] || { echo "FAIL /ready is $code before the migrations, expected 503"; exit 1; }
ENV_FILE=$work/env PG_CONTAINER=$(dc ps -q postgres) npm run --silent db:migrate
curl -fsS "$api_url/ready" >/dev/null && echo "ok   payments-api /ready (503 before the migrations)"
curl -fsS "$worker_url/health" >/dev/null && echo "ok   ledger-worker /health"
TARGET_URL=$api_url npx playwright test --project=smoke
npm run --silent test:postman -- --env-var "baseUrl=$api_url" --env-var persistence=postgres
# everything but the Mangopay faults (no WireMock here), Kafka -> ledger included
mvn -B -q -f tests/karate/pom.xml test -Dtest=PaymentsApiTest "-DbaseUrl=$api_url" "-DledgerUrl=$worker_url" \
  -Dpersistence=postgres "-Dtags=~@resilience"

# a row refused by PostgreSQL never reaches the server log
dc exec -T postgres psql -U postgres -d payments >/dev/null 2>&1 \
  -c "INSERT INTO app.payers VALUES ('bad', 'user_m_x', 'Ada', 'Lovelace', 'leak@example.com', now())" || true
dc logs postgres | grep "chk_payers_id" >/dev/null || { echo "FAIL the refusal is not in the PostgreSQL log"; exit 1; }
if dc logs postgres | grep "leak@example.com" | grep "DETAIL"; then echo "FAIL email in the PostgreSQL log"; exit 1; fi
echo "ok   PostgreSQL logs a refusal without the row"

# a payer and its session survive the restart of the API
unique=$(openssl rand -hex 8) password=$(openssl rand -hex 24)
payer=$(sign_up "$api_url" "restart.$unique@example.com" "$password" "restart-$unique")
cookie=$(sign_in "$api_url" "restart.$unique@example.com" "$password")
dc restart payments-api
for _ in $(seq 1 60); do curl -fsS "$api_url/ready" >/dev/null 2>&1 && break; sleep 1; done
[ "$(read_payer "$api_url" "$payer" "$cookie")" = "$payer" ] || { echo "FAIL payer or session lost by the restart"; exit 1; }
echo "ok   payer and session still there after a restart"

# webhook -> outbox -> Kafka -> ledger, and the ledger survives the restart of the worker
resource=payin_images_$(openssl rand -hex 8)
entries() { curl -fsS "$worker_url/entries?resourceId=$resource" 2>/dev/null || true; }
wait_for_entry() {
  for _ in $(seq 1 60); do grep -q "$resource" <<<"$(entries)" && return; sleep 1; done
  echo "FAIL $1"; dc logs --tail 50 payments-api ledger-worker; exit 1
}
curl -fsS "$api_url/hooks/mangopay?EventType=PAYIN_NORMAL_SUCCEEDED&RessourceId=$resource&Date=1765980000" >/dev/null
wait_for_entry "the event of $resource did not reach the ledger"
recorded=$(entries)
dc restart ledger-worker
wait_for_entry "the ledger lost $resource in the restart"
[ "$(entries)" = "$recorded" ] || { echo "FAIL the ledger changed in the restart"; exit 1; }
echo "ok   webhook recorded in the ledger, still there after a restart"

dc stop "${services[@]}"
for svc in "${services[@]}"; do
  code=$(docker inspect -f '{{.State.ExitCode}}' "$(dc ps -aq "$svc")")
  [ "$code" = 0 ] || { echo "FAIL $svc stopped with exit code $code (killed before closing)"; exit 1; }
  echo "ok   $svc stopped cleanly (exit 0)"
done
