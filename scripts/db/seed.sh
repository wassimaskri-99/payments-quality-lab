#!/usr/bin/env bash
# Fills both databases with payments that look like real ones (docs/data/seed.md), for development and demos.
# Run it after the migrations. Running it again changes nothing. Never on preprod or prod: refused.
# DEMO_PASSWORD=... : also an account for each of the 8 payers, with this password (12 characters at least). Without it, nobody
# can sign in as them. Never written anywhere: only its scrypt hash goes to the database.
# Usage: [DEMO_PASSWORD=...] scripts/db/seed.sh
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$here/lib.sh"

load_env_file
case "${ENV_NAME:-local}" in local | test) ;; *) fail "ENV_NAME=$ENV_NAME: fake payments are for local and test only" ;; esac
case "${PGHOST:-127.0.0.1}" in 127.0.0.1 | localhost) ;; *) fail "PGHOST=$PGHOST: only a database of this machine" ;; esac
command -v psql >/dev/null || find_pg_tools

demo_hash=
if [ -n "${DEMO_PASSWORD:-}" ]; then
  demo_hash=$(printf %s "$DEMO_PASSWORD" | npm run -s --prefix "$here/../.." password:hash) || fail "DEMO_PASSWORD refused, nothing written"
fi
# printf is a builtin: the hash is in no argument of a process
settings() { printf "SELECT set_config('seed.demo_hash', '%s', false) \\g /dev/null\n" "$demo_hash"; }
files_of() {
  case "$1" in payments) echo "scenarios payments accounts" ;; *) echo "scenarios $1" ;; esac
}

for service in $SERVICES; do
  (
    use_service "$service"
    { settings; for file in $(files_of "$service"); do cat "$here/seed/$file.sql"; done; } |
      pg_tool psql -X -q -v ON_ERROR_STOP=1 --single-transaction
  ) || fail "seed of $service failed, nothing written in it. Migrations first: npm run db:migrate"
  echo "ok   $service seeded"
done
if [ -n "$demo_hash" ]; then echo "ok   the 8 payers can sign in with DEMO_PASSWORD (an account made by an earlier run keeps its password)"
else echo "note no DEMO_PASSWORD: the payers have no account, nobody can sign in as them"; fi
