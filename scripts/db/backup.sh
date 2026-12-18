#!/usr/bin/env bash
# Backup of one or all databases: pg_dump custom format + SHA-256, then retention.
# Usage: scripts/db/backup.sh [payments|ledger|all] [premigrate]
#   BACKUP_DIR (default backups/, git-ignored). The files contain emails: never commit or send them anywhere.
set -euo pipefail
umask 077 # readable by their owner only
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$here/lib.sh"

partial= # not local: the trap also runs outside the function
trap '[ -z "$partial" ] || rm -f "$partial"' EXIT

backup() {
  local service=$1 label=$2 name
  use_service "$service"
  name="$service-$(date -u +%Y%m%dT%H%M%SZ)$label.dump"
  [ ! -e "$BACKUP_DIR/$name" ] || fail "$name already exists"
  partial=$BACKUP_DIR/$name.partial
  pg_tool pg_dump --format=custom --schema=app --no-password > "$partial"
  pg_tool pg_restore --list < "$partial" >/dev/null # a readable archive, not a truncated one
  # the checksum first: a .dump that exists can always be verified
  echo "$(sha256 < "$partial" | cut -d ' ' -f 1)  $name" > "$BACKUP_DIR/$name.sha256"
  mv "$partial" "$BACKUP_DIR/$name"
  "$here/retention.sh" "$BACKUP_DIR" "$service"
  echo "backup $BACKUP_DIR/$name"
}

target=${1:-all}
label=${2:+-$2}
load_env_file
find_pg_tools
mkdir -p "$BACKUP_DIR"
find "$BACKUP_DIR" -name '*.partial' -mmin +60 -delete # left by a killed backup; they contain emails
if [ "$target" = all ]; then
  status=0
  # one process each: the failure of a database does not prevent the backup of the others
  for service in $SERVICES; do "$here/backup.sh" "$service" ${2:+"$2"} || status=1; done
  exit "$status"
fi
backup "$target" "$label"
