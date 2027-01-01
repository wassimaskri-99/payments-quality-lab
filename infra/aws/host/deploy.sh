#!/usr/bin/env bash
# On the instance, as root, run by the document of Systems Manager (template.yml): starts one version. It can run again.
# The secrets are made here the first time, and live in Parameter Store (SecureString): never in an argument, in the output
# or in a file of the disk (the environment of a container is on the disk, which is encrypted).
# Environment: STACK, REGISTRY, VERSION, AWS_DEFAULT_REGION
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
: "${STACK:?}" "${REGISTRY:?}" "${VERSION:?}"
DATABASE_ATTEMPTS=60 # of 10 s: RDS takes about 5 minutes to start

read_parameter() { aws ssm get-parameter --with-decryption --name "/$STACK/$1" --query Parameter.Value --output text; }

# keep <name>: stores what it reads. Without --overwrite: a secret that exists, but could not be read, is never replaced.
keep() { aws ssm put-parameter --name "/$STACK/$1" --type SecureString --value file:///dev/stdin >/dev/null; }

# secret <name>: its value, made when it does not exist
secret() {
  local value
  if value=$(read_parameter "$1" 2>/dev/null); then printf %s "$value"; return; fi
  value=$(openssl rand -hex 24)
  printf %s "$value" | keep "$1" || return # inside $(...), a failure would be forgotten, and the value lost
  printf %s "$value"
}

ops() { docker run --rm -e PGHOST -e PGUSER -e PGPASSWORD "$@"; }
OPS=$REGISTRY/ops:$VERSION

DB_HOST=$(read_parameter db-host)
PUBLIC_URL=$(read_parameter public-url)
PAYMENTS_MIGRATOR_PASSWORD=$(secret payments-migrator-password)
PAYMENTS_APP_PASSWORD=$(secret payments-app-password)
LEDGER_MIGRATOR_PASSWORD=$(secret ledger-migrator-password)
LEDGER_APP_PASSWORD=$(secret ledger-app-password)
admin_password=$(secret admin-password)
export REGISTRY VERSION DB_HOST PUBLIC_URL PGHOST=$DB_HOST
export PAYMENTS_MIGRATOR_PASSWORD PAYMENTS_APP_PASSWORD LEDGER_MIGRATOR_PASSWORD LEDGER_APP_PASSWORD

if ! ADMIN_ACCOUNTS=$(read_parameter admin-accounts 2>/dev/null); then
  hash=$(printf %s "$admin_password" |
    docker run --rm -i "$REGISTRY/payments-api:$VERSION" node services/payments-api/src/main/hash-password.js)
  ADMIN_ACCOUNTS=admin@example.com=$hash
  printf %s "$ADMIN_ACCOUNTS" | keep admin-accounts
fi
export ADMIN_ACCOUNTS
docker compose pull -q

for ((i = 1; ; i++)); do
  timeout 5 bash -c "</dev/tcp/$DB_HOST/5432" 2>/dev/null && break
  [ "$i" -lt "$DATABASE_ATTEMPTS" ] || { echo "ERROR the database does not answer: is it started?" >&2; exit 1; }
  sleep 10
done
PGUSER=postgres PGPASSWORD=$(read_parameter db-master-password) ops \
  -e PAYMENTS_MIGRATOR_PASSWORD -e PAYMENTS_APP_PASSWORD -e LEDGER_MIGRATOR_PASSWORD -e LEDGER_APP_PASSWORD \
  "$OPS" node init-rds.mjs
# The worker of before writes no double entry: once the ledger is migrated, each of its events would go to the DLQ (ADR 0017).
# The events wait in Kafka. The API of before goes on: its migrations only add.
docker compose stop ledger-worker
if ! ops -e PAYMENTS_MIGRATOR_PASSWORD -e LEDGER_MIGRATOR_PASSWORD "$OPS" ./migrate.sh; then
  # the ledger is the last one migrated, in one transaction: it has not changed. Nothing to start the first time
  docker compose start ledger-worker || true
  echo "ERROR the migrations have failed: the version of before goes on" >&2
  exit 1
fi

docker compose up -d --remove-orphans --wait --wait-timeout 300 || { docker compose logs --tail 30 --no-color >&2; exit 1; }
for ((i = 1; i <= 30; i++)); do
  if curl -fsS -o /dev/null http://127.0.0.1:8080/ready 2>/dev/null; then
    docker image prune -af >/dev/null # the images of the versions before
    docker logout "${REGISTRY%%/*}" >/dev/null
    echo "ok   $VERSION is ready"
    exit 0
  fi
  sleep 2
done
echo "ERROR payments-api is not ready" >&2
docker compose logs --tail 30 --no-color payments-api >&2
exit 1
