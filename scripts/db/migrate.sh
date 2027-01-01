#!/usr/bin/env bash
# Runs the SQL migrations of one service, after a backup of its database. All pending migrations run in one
# transaction: if one fails, the schema is unchanged.
# Usage: scripts/db/migrate.sh <payments|ledger> up | down [count, default 1]
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$here/lib.sh"

service=${1:-} direction=${2:-} count=${3:-}
case "$direction" in up | down) ;; *) fail "usage: scripts/db/migrate.sh <service> up|down [count]" ;; esac
case "$service" in
  payments) migrations="$here/../../services/payments-api/migrations" ;;
  ledger) migrations="$here/../../services/ledger-worker/migrations" ;;
  *) fail "unknown service \"$service\" (expected: $SERVICES)" ;;
esac

load_env_file
find_pg_tools
use_service "$service"
backup=$(PG_CONTAINER="${PG_CONTAINER:-}" "$here/backup.sh" "$service" premigrate | sed -n 's/^backup //p')
echo "backup before migration: $backup"
"$here/../../node_modules/.bin/node-pg-migrate" "$direction" ${count:+"$count"} \
  --migrations-dir "$migrations" --schema app --no-verbose ||
  fail "migration failed, nothing applied. To go back to the backup anyway: scripts/db/restore.sh $service $backup --force"
