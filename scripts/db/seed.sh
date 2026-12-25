#!/usr/bin/env bash
# Fills both databases with payments that look like real ones (docs/data/seed.md), for development and demos.
# Run it after the migrations. Running it again changes nothing. Never on preprod or prod: refused.
# Usage: scripts/db/seed.sh
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$here/lib.sh"

load_env_file
case "${ENV_NAME:-local}" in local | test) ;; *) fail "ENV_NAME=$ENV_NAME: fake payments are for local and test only" ;; esac
case "${PGHOST:-127.0.0.1}" in 127.0.0.1 | localhost) ;; *) fail "PGHOST=$PGHOST: only a database of this machine" ;; esac
command -v psql >/dev/null || find_pg_tools
for service in $SERVICES; do
  (
    use_service "$service"
    cat "$here/seed/scenarios.sql" "$here/seed/$service.sql" |
      pg_tool psql -X -q -v ON_ERROR_STOP=1 --single-transaction
  ) || fail "seed of $service failed, nothing written in it. Migrations first: npm run db:migrate"
  echo "ok   $service seeded"
done
