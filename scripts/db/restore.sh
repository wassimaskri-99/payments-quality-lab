#!/usr/bin/env bash
# Restores one database from a backup file, in one transaction: on failure the database is unchanged.
# Usage: scripts/db/restore.sh <payments|ledger> <file.dump> [--force]
#   Refuses a file whose SHA-256 is missing or wrong, and a database that already has tables (unless --force).
set -euo pipefail
umask 077
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$here/lib.sh"

service=${1:-} file=${2:-} option=${3:-}
[ -n "$service" ] && [ -n "$file" ] || fail "usage: scripts/db/restore.sh <payments|ledger> <file.dump> [--force]"
[ -z "$option" ] || [ "$option" = --force ] || fail "unknown option $option"
[ -f "$file" ] || fail "$file not found"
[ -f "$file.sha256" ] || fail "$file.sha256 not found: the backup cannot be verified"
# the digest of this very file, not of the name written in the .sha256
[ "$(sha256 < "$file" | cut -d ' ' -f 1)" = "$(cut -d ' ' -f 1 "$file.sha256")" ] ||
  fail "SHA-256 mismatch: $file is damaged or was modified"
case "$(basename "$file")" in "$service"-*) ;; *) fail "$file is not a backup of $service" ;; esac

load_env_file
find_pg_tools
use_service "$service"
tables=$(pg_tool psql -X -At -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'app'")
if [ "$tables" != 0 ] && [ "$option" != --force ]; then
  fail "database $service is not empty ($tables tables): use --force to replace its content"
fi

# The SQL goes through a file, not a pipe: if pg_restore fails half-way, nothing is sent to the database.
sql=$(mktemp)
trap 'rm -f "$sql"' EXIT
echo 'SET client_min_messages = warning; DROP SCHEMA IF EXISTS app CASCADE;' > "$sql"
pg_tool pg_restore --file=- < "$file" >> "$sql"
pg_tool psql -X -q -v ON_ERROR_STOP=1 --single-transaction < "$sql" >/dev/null
echo "restored $service from $file"
