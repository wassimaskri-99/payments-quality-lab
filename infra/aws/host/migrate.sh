#!/bin/sh
# Pending migrations of both services. In the image "ops": on RDS the backup before them is the point-in-time recovery, not
# the pg_dump of scripts/db/migrate.sh. Connection: PGHOST, PGSSLMODE...
set -eu
cd "$(dirname "$0")"
run() { # service, folder of its migrations, password of its migrator
  PGDATABASE=$1 PGUSER=$1_migrator PGPASSWORD=$3 node_modules/.bin/node-pg-migrate up \
    --migrations-dir "$2" --schema app --no-verbose
  echo "ok   $1: migrated"
}
run payments migrations/payments-api "$PAYMENTS_MIGRATOR_PASSWORD"
run ledger migrations/ledger-worker "$LEDGER_MIGRATOR_PASSWORD"
