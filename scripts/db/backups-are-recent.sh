#!/usr/bin/env bash
# Healthcheck of db-backup: exit 0 when every database has a verified daily backup of less than 25 h.
# Usage: scripts/db/backups-are-recent.sh <directory>
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
for service in $SERVICES; do
  recent=$(find "$1" -name "$service-*Z.dump.sha256" -mmin -1500)
  [ -n "$recent" ] || fail "no recent backup of $service"
done
