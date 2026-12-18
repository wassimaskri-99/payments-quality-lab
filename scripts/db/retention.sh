#!/usr/bin/env bash
# Keeps, for one database: the newest backup of each of the last 7 days that have one, the newest of each of
# the last 4 weeks that have one, and the 5 newest "premigrate" backups. Deletes the others.
# Usage: scripts/db/retention.sh <directory> <service>
set -euo pipefail
DAILY=7 WEEKLY=4 PREMIGRATE=5
dir=$1 service=$2

# Monday-based week number of a YYYYMMDD date (days since 1970-01-01, a Thursday). Arithmetic because
# `date -d` differs between macOS, Alpine and Debian.
week_of() {
  local y=$((10#${1:0:4})) m=$((10#${1:4:2})) d=$((10#${1:6:2}))
  if [ "$m" -le 2 ]; then y=$((y - 1)); m=$((m + 12)); fi
  echo $(((365 * y + y / 4 - y / 100 + y / 400 + (153 * (m - 3) + 2) / 5 + d - 719469 + 3) / 7))
}

# newest first: the name contains the UTC date and time
newest_first() { find "$dir" -maxdepth 1 -name "$1" | sed 's|.*/||' | sort -r; }

keep=" " days=0 weeks=0 last_day="" last_week=""
for file in $(newest_first "$service-????????T??????Z.dump"); do
  day=${file#"$service-"}; day=${day:0:8}
  week=$(week_of "$day")
  if [ "$day" != "$last_day" ]; then
    last_day=$day
    if [ "$days" -lt "$DAILY" ]; then days=$((days + 1)); keep="$keep$file "; fi
  fi
  if [ "$week" != "$last_week" ]; then
    last_week=$week
    if [ "$weeks" -lt "$WEEKLY" ]; then weeks=$((weeks + 1)); keep="$keep$file "; fi
  fi
done
count=0
for file in $(newest_first "$service-????????T??????Z-premigrate.dump"); do
  count=$((count + 1))
  if [ "$count" -le "$PREMIGRATE" ]; then keep="$keep$file "; fi
done

for file in $(newest_first "$service-????????T??????Z*.dump"); do
  case "$keep" in
    *" $file "*) ;;
    *) rm -f "$dir/$file" "$dir/$file.sha256"; echo "deleted $file (retention)" ;;
  esac
done
