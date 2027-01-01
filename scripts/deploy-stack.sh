#!/usr/bin/env bash
# Starts the whole stack of one environment on this machine: mock, API, worker, Kafka, PostgreSQL and its migrations.
# The passwords of the database are made for this deployment and never printed.
# Usage: scripts/deploy-stack.sh <test|preprod|prod>   (used by deploy.yml)
# Remove it, data included: docker compose --profile kafka --profile db down -v   (without the profiles, the database stays)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
settings=config/env/${1:?usage: scripts/deploy-stack.sh <test|preprod|prod>}.env
[ -f "$settings" ] || { echo "ERROR no $settings" >&2; exit 1; }

for name in POSTGRES PAYMENTS_MIGRATOR PAYMENTS_APP LEDGER_MIGRATOR LEDGER_APP; do
  export "${name}_PASSWORD=$(openssl rand -hex 24)"
done
export POSTGRES_PORT=${POSTGRES_PORT:-55432} # 5432 is often taken
export BACKUP_UID=$(id -u) BACKUP_GID=$(id -g)
mkdir -p backups # by this user: Docker would create it as root
dc() { docker compose --env-file "$settings" --profile kafka --profile db "$@"; }

# PostgreSQL only reads its passwords when its volume is created: the new ones would never open an old database
volume=$(dc config --format json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).volumes["postgres-data"].name')
if docker volume inspect "$volume" >/dev/null 2>&1; then
  echo "ERROR the volume $volume exists, with the passwords of another deployment. Remove it, data included:" >&2
  echo "  docker compose --profile kafka --profile db down -v" >&2
  exit 1
fi

dc build
dc up -d --wait postgres
ENV_FILE=/dev/null PG_CONTAINER=$(dc ps -q postgres) npm run --silent db:migrate
# after the migrations: a worker older than its schema would put its messages aside (docs/adr/0017-double-entry-ledger.md)
dc up -d
npx wait-on -t 120000 http://127.0.0.1:3000/health http://127.0.0.1:3100/health
npx wait-on -t 30000 http-get://127.0.0.1:3000/ready
