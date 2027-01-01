#!/usr/bin/env bash
# Starts the whole stack of one environment on this machine: mock, API, worker, Kafka, PostgreSQL and its migrations.
# The passwords of the database are made for this deployment and never printed.
# Usage: scripts/deploy-stack.sh <test|preprod|prod>   (used by deploy.yml; `docker compose down -v` removes it)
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

dc up -d --build
npx wait-on -t 120000 http://127.0.0.1:3000/health http://127.0.0.1:3100/health
ENV_FILE=/dev/null PG_CONTAINER=$(dc ps -q postgres) npm run --silent db:migrate
npx wait-on -t 30000 http-get://127.0.0.1:3000/ready
