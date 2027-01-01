#!/usr/bin/env bash
# Runs the Karate suite in one mode: starts what the mode needs, runs it, stops everything.
#
# Usage: scripts/karate.sh default|resilience|kafka|refunds|outage [maven options]
#   default     payments-api -> Prism                     everything except @resilience and @kafka
#   resilience  payments-api -> WireMock -> Prism         @resilience
#   refunds     payments-api -> mock that remembers       @remembering-mangopay: payments paid, then refunded
#   kafka       mock that remembers + ledger-worker        @kafka, on a real broker (KAFKA_BROKERS, default localhost:9092)
#   outage      both services on a PostgreSQL that is cut  @outage (needs Docker and a broker)
#
#   PERSISTENCE=memory|postgres  storage of the services (default memory; postgres needs Docker)
#   PQL_PORT_OFFSET              moves every port, like the Playwright lanes (tests/support/ports.ts)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
. scripts/high-limits.sh

mode=${1:-}
case "$mode" in default | resilience | kafka | refunds | outage) shift ;; *) echo "usage: scripts/karate.sh default|resilience|kafka|refunds|outage" >&2; exit 2 ;; esac
[ "$mode" != outage ] || PERSISTENCE=postgres
export PERSISTENCE=${PERSISTENCE:-memory} PQL_PORT_OFFSET=${PQL_PORT_OFFSET:-0}
at() { echo $(($1 + PQL_PORT_OFFSET)); }
api=$(at 3300) worker=$(at 3400) prism=$(at 4010) wiremock=$(at 4020) mangopay=$(at 4030) postgres=$(at 5440) control=$(at 5441) switch=$(at 5442) switch_control=$(at 5443)
database=$postgres # the port the services use
logs=$(mktemp -d)
# newer than the results of this mode = the run did not finish: the dashboard says so instead of showing the run before
mkdir -p tests/karate/target && touch "tests/karate/target/.started-$mode"

set -m # each service gets its own process group, so that its children stop with it
pids=()
finish() {
  code=$?
  for pid in ${pids[@]+"${pids[@]}"}; do kill -TERM -- "-$pid" 2>/dev/null || true; done
  wait
  [ "$code" = 0 ] || tail -n 20 "$logs"/*.log
  rm -rf "$logs"
  node --import tsx tests/support/karate-dashboard/generate.ts || true # reports/karate/index.html, green or red
}
trap finish EXIT
start() { # name, url to wait for, command...
  local name=$1 url=$2
  shift 2
  if curl -s -o /dev/null "http://127.0.0.1:${url##*:}"; then echo "FAIL port ${url##*:} is already used ($name)"; exit 1; fi
  "$@" >"$logs/$name.log" 2>&1 &
  pids+=($!)
  node_modules/.bin/wait-on -t 120000 "$url" || { echo "FAIL $name did not start"; exit 1; }
}

if [ "$PERSISTENCE" = postgres ]; then
  for name in POSTGRES PAYMENTS_MIGRATOR PAYMENTS_APP LEDGER_MIGRATOR LEDGER_APP; do
    export "${name}_PASSWORD=$(openssl rand -hex 24)"
  done
  start postgres "http-get://127.0.0.1:$control" node --import tsx tests/support/postgres-server.ts
fi
if [ "$mode" = outage ]; then
  start database-switch "tcp:$switch_control" env DB_TARGET_PORT="$postgres" DB_SWITCH_PORT="$switch" \
    DB_SWITCH_CONTROL_PORT="$switch_control" node --import tsx tests/support/database-switch.ts
  database=$switch
fi
start prism "tcp:$prism" node_modules/.bin/prism mock -d contracts/mangopay-subset.yaml -p "$prism" -h 127.0.0.1

provider=http://127.0.0.1:$prism
options=("-DbaseUrl=http://127.0.0.1:$api" "-DprismUrl=$provider" "-Dpersistence=$PERSISTENCE")
start_worker() {
  export KAFKA_BROKERS=${KAFKA_BROKERS:-localhost:9092} KAFKA_TOPIC_PREFIX=karate$$. # nobody else's events
  start worker "http-get://127.0.0.1:$worker/health" env WORKER_PORT="$worker" DB_PORT="$database" \
    DB_PASSWORD="${LEDGER_APP_PASSWORD:-}" node --import tsx services/ledger-worker/src/main/worker.ts
  export LEDGER_URL=http://127.0.0.1:$worker # for the dashboard of the API
  options+=("-DledgerUrl=$LEDGER_URL")
}
start_mangopay() { # the mock that remembers its payments: they are really paid, and it notifies them
  start mangopay "tcp:$mangopay" env MANGOPAY_MOCK_PORT="$mangopay" PRISM_PORT="$prism" REFUND_RESULT=later \
    HOOK_DELAY_MS=400 HOOK_URL="http://127.0.0.1:$api/hooks/mangopay" node --import tsx mocks/mangopay/server.ts
  provider=http://127.0.0.1:$mangopay
  options+=("-DmangopayUrl=$provider")
}
case "$mode" in
  resilience)
    start wiremock "tcp:$wiremock" node_modules/.bin/wiremock --root-dir mocks/wiremock --port "$wiremock" \
      --bind-address 127.0.0.1 --proxy-all "$provider" --disable-banner
    provider=http://127.0.0.1:$wiremock
    options+=(-Dtags=@resilience "-DwiremockUrl=$provider" -DreportDir=target/karate-reports-resilience)
    export IDEMPOTENCY_WAIT_MS=1000 ;; # shorter than a slow Mangopay: a second identical call gets 409
  kafka)
    start_worker
    start_mangopay
    options+=(-Dtags=@kafka -DreportDir=target/karate-reports-kafka) ;;
  outage)
    start_worker
    options+=(-Dtags=@outage "-DdatabaseSwitchUrl=http://127.0.0.1:$switch_control" -DreportDir=target/karate-reports-outage) ;;
  refunds)
    unset KAFKA_BROKERS
    start_mangopay
    options+=(-Dtags=@remembering-mangopay\;~@kafka -DreportDir=target/karate-reports-refunds) ;;
  default) unset KAFKA_BROKERS ;;
esac
start api "http-get://127.0.0.1:$api/health" env PORT="$api" LOG=off TEST_HOOKS=1 TEST_SESSIONS=1 MANGOPAY_BASE_URL="$provider" \
  PROVIDER_TIMEOUT_MS=800 PROVIDER_MAX_ATTEMPTS=3 PROVIDER_BACKOFF_MS=50 DB_PORT="$database" \
  DB_PASSWORD="${PAYMENTS_APP_PASSWORD:-}" node --import tsx services/payments-api/src/main/server.ts

mvn -B -f tests/karate/pom.xml test "${options[@]}" "$@"
