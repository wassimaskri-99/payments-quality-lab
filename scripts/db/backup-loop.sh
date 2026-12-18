#!/usr/bin/env bash
# Process of the compose service db-backup: one backup of every database at start, then one a day.
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DAY=86400 RETRY=600
trap 'exit 0' TERM INT
while true; do
  if "$here/backup.sh" all; then pause=$DAY; else echo "backup failed, next try in $RETRY s" >&2; pause=$RETRY; fi
  sleep "$pause" & wait $! # interruptible by SIGTERM
done
