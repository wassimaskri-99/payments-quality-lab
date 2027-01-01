#!/usr/bin/env bash
# Restore drill: proves that a backup is usable, with the real scripts and two throw-away containers.
#   1. source databases: init script, migrations, payers and a webhook through the API, one ledger entry and its postings
#   2. backup of both (pg_dump + SHA-256)
#   3. a damaged file is refused
#   4. restore both into a new container; a second restore is refused without --force, accepted with it
#   5. same row count per table, same constraints, indexes, triggers, functions and rights; the restored triggers still refuse
#   6. the API started on the restored database is ready, lets the payers sign in and read themselves, and passes the smoke tests
# Needs Docker and `npm ci`. Touches neither your .env, nor ./backups, nor the compose volumes.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
. scripts/person.sh
. scripts/high-limits.sh
IMAGE=postgres:18.7-alpine
PAYERS=5
offset=${PQL_PORT_OFFSET:-0}
api_port=$((3390 + offset)) mock_port=$((4090 + offset))
api=http://127.0.0.1:$api_port
work=$(mktemp -d)
password=$(openssl rand -hex 24) # of the payers
containers=() pids=()

fail() { echo "FAIL $*" >&2; exit 1; }
cleanup() {
  for pid in ${pids[@]+"${pids[@]}"}; do kill "$pid" 2>/dev/null || true; done
  for id in ${containers[@]+"${containers[@]}"}; do docker rm -f -v "$id" >/dev/null 2>&1 || true; done
  rm -rf "$work"
}
trap cleanup EXIT

wait_for() { # description, then a command
  local what=$1; shift
  for _ in $(seq 1 120); do "$@" >/dev/null 2>&1 && return; sleep 0.5; done
  fail "$what is not up after 60 s"
}

for name in POSTGRES PAYMENTS_MIGRATOR PAYMENTS_APP LEDGER_MIGRATOR LEDGER_APP; do
  export "${name}_PASSWORD=$(openssl rand -hex 24)"
done
export ENV_FILE=/dev/null BACKUP_DIR=$work/backups

start_database() { # sets PG_CONTAINER and PGPORT, used by the scripts
  PG_CONTAINER=$(docker run -d -p 127.0.0.1::5432 -v "$PWD/infra/postgres/init:/docker-entrypoint-initdb.d:ro" \
    -e POSTGRES_PASSWORD -e PAYMENTS_MIGRATOR_PASSWORD -e PAYMENTS_APP_PASSWORD \
    -e LEDGER_MIGRATOR_PASSWORD -e LEDGER_APP_PASSWORD "$IMAGE")
  containers+=("$PG_CONTAINER")
  wait_for "PostgreSQL" docker exec "$PG_CONTAINER" pg_isready -h 127.0.0.1 -U postgres
  PGPORT=$(docker port "$PG_CONTAINER" 5432/tcp | sed 's/.*://')
  export PG_CONTAINER PGPORT
}

start_api() {
  PERSISTENCE=postgres DB_PORT=$PGPORT DB_PASSWORD=$PAYMENTS_APP_PASSWORD KAFKA_BROKERS='' LOG=off PORT=$api_port \
    PROVIDER_MODE=mock MANGOPAY_BASE_URL=http://127.0.0.1:$mock_port \
    node --import tsx services/payments-api/src/main/server.ts &
  api_pid=$!
  pids+=("$api_pid")
  wait_for "payments-api" curl -fsS "$api/ready"
}

query() { docker exec "$PG_CONTAINER" psql -X -At -v ON_ERROR_STOP=1 -U postgres -d "${database:-payments}" -c "$1"; }
row_counts() {
  for table in $(query "SELECT tablename FROM pg_tables WHERE schemaname = 'app' ORDER BY 1"); do
    echo "$table $(query "SELECT count(*) FROM app.$table")"
  done
}
structure() {
  query "SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid) FROM pg_constraint
         WHERE connamespace = 'app'::regnamespace ORDER BY 1, 2"
  query "SELECT indexdef FROM pg_indexes WHERE schemaname = 'app' ORDER BY 1"
  query "SELECT relname, relowner::regrole, array(SELECT unnest(relacl)::text ORDER BY 1) FROM pg_class
         WHERE relnamespace = 'app'::regnamespace AND relkind = 'r' ORDER BY 1"
  query "SELECT pg_get_triggerdef(oid), tgenabled FROM pg_trigger
         WHERE tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'app'::regnamespace) AND NOT tgisinternal ORDER BY 1"
  query "SELECT pg_get_functiondef(oid), proowner::regrole, array(SELECT unnest(proacl)::text ORDER BY 1) FROM pg_proc
         WHERE pronamespace = 'app'::regnamespace ORDER BY 1"
}

echo "--- 1. source database"
node_modules/.bin/prism mock -d contracts/mangopay-subset.yaml -p "$mock_port" -h 127.0.0.1 >"$work/mock.log" 2>&1 &
pids+=("$!")
start_database
wait_for "Mangopay mock" nc -z 127.0.0.1 "$mock_port"
scripts/db/migrate.sh payments up
scripts/db/migrate.sh ledger up
start_api
for i in $(seq 1 "$PAYERS"); do
  sign_up "$api" "drill$i@example.com" "$password" "restore-drill-key-$i" >"$work/payer-$i.json"
done
curl -fsS "$api/hooks/mangopay?EventType=PAYIN_NORMAL_SUCCEEDED&RessourceId=drill&Date=1765980000" >/dev/null
kill "$api_pid" && wait "$api_pid" || fail "the API did not stop cleanly"
event=evt_$(openssl rand -hex 12)
database=ledger query "INSERT INTO app.processed_events (event_id, type, resource_id, occurred_at, partition, \"offset\")
                       VALUES ('$event', 'PAYIN_NORMAL_SUCCEEDED', 'drill', now(), 0, 0)"
# both in one transaction: an entry without its postings is refused at the commit
database=ledger query "INSERT INTO app.ledger_entries (event_id, payin_id, amount_cents, currency, direction)
                       VALUES ('$event', 'pay_0123456789ab', 2500, 'EUR', 'credit');
                       INSERT INTO app.ledger_postings (entry_id, account, direction, amount_cents, currency)
                       SELECT id, account, CASE account WHEN 'mangopay_clearing' THEN 'debit' ELSE 'credit' END, amount_cents, currency
                       FROM app.ledger_entries, unnest(ARRAY['mangopay_clearing', 'beneficiary_payable']) AS account"
counts=$(row_counts)
ledger_counts=$(database=ledger row_counts)
structure >"$work/structure-source"
database=ledger structure >"$work/structure-ledger"
echo "$counts"
echo "$ledger_counts"
grep -qx "webhook_receipts 1" <<<"$counts" || fail "expected 1 webhook receipt in the source"
grep -qx "ledger_entries 1" <<<"$ledger_counts" || fail "expected 1 ledger entry in the source"
grep -qx "ledger_postings 2" <<<"$ledger_counts" || fail "expected 2 postings in the source"
grep -qx "payers $PAYERS" <<<"$counts" || fail "expected $PAYERS payers in the source"

echo "--- 2. backup"
dump=$(scripts/db/backup.sh payments | sed -n 's/^backup //p')
ledger_dump=$(scripts/db/backup.sh ledger | sed -n 's/^backup //p')
[ -s "$dump" ] && [ -s "$ledger_dump" ] || fail "no backup file"

# one database fails: the other is saved, the command fails and the healthcheck of db-backup sees it
partial=$work/partial
if BACKUP_DIR=$partial LEDGER_MIGRATOR_PASSWORD='' scripts/db/backup.sh all 2>"$work/refusal"; then
  fail "the failure of one database is hidden"
fi
ls "$partial"/payments-*Z.dump >/dev/null || fail "payments was not saved"
if scripts/db/backups-are-recent.sh "$partial" 2>"$work/refusal"; then fail "healthy without a ledger backup"; fi
cat "$work/refusal"
BACKUP_DIR=$partial scripts/db/backup.sh ledger >/dev/null
scripts/db/backups-are-recent.sh "$partial" || fail "not healthy with both backups"

echo "--- 3. a damaged file is refused"
cp "$dump" "$work/payments-damaged.dump"
cp "$dump.sha256" "$work/payments-damaged.dump.sha256"
printf 'x' >>"$work/payments-damaged.dump"
if scripts/db/restore.sh payments "$work/payments-damaged.dump" 2>"$work/refusal"; then fail "damaged file accepted"; fi
grep "SHA-256 mismatch" "$work/refusal" || fail "refused for another reason: $(cat "$work/refusal")"

echo "--- 4. restore into a new container"
start_database
started=$SECONDS
scripts/db/restore.sh payments "$dump"
scripts/db/restore.sh ledger "$ledger_dump"
if scripts/db/restore.sh payments "$dump" 2>"$work/refusal"; then fail "a non-empty database was overwritten"; fi
grep "is not empty" "$work/refusal" || fail "refused for another reason: $(cat "$work/refusal")"
query "INSERT INTO app.payers VALUES ('usr_afterbackup1', 'user_m_after', 'After', 'Backup', 'after@example.com', now())"
scripts/db/restore.sh payments "$dump" --force

echo "--- 5. same content"
diff <(echo "$counts") <(row_counts) || fail "row counts differ"
structure | diff "$work/structure-source" - || fail "constraints, indexes, triggers, functions or rights differ"
diff <(echo "$ledger_counts") <(database=ledger row_counts) || fail "row counts of the ledger differ"
database=ledger structure | diff "$work/structure-ledger" - || fail "structure of the ledger differs"
echo "same rows, $(cat "$work"/structure-* | grep -c .) lines of constraints, indexes, rights, triggers and functions"
if database=ledger query "DELETE FROM app.ledger_postings WHERE account = 'mangopay_clearing'" 2>"$work/refusal"; then
  fail "the restored ledger accepts an entry that is not balanced"
fi
grep "missing or not balanced" "$work/refusal" || fail "refused for another reason: $(cat "$work/refusal")"

echo "--- 6. API on the restored database"
start_api
for i in $(seq 1 "$PAYERS"); do
  cookie=$(sign_in "$api" "drill$i@example.com" "$password") || fail "drill$i cannot sign in any more"
  read_payer "$api" "$(cat "$work/payer-$i.json")" "$cookie" | diff "$work/payer-$i.json" - || fail "payer $i changed"
done
TARGET_URL=$api npx playwright test --project=smoke --reporter=line
echo "restore drill OK: back in service $((SECONDS - started)) s after the start of the restore"
