# Shared by the database scripts (sourced). Passwords only travel through the environment (PGPASSWORD):
# never in an argument, never printed.
SERVICES="payments ledger"
BACKUP_DIR=${BACKUP_DIR:-backups}

fail() { echo "ERROR $*" >&2; exit 1; }

# Passwords of .env for a local run. ENV_FILE=/dev/null: take the environment as it is (containers, CI).
load_env_file() {
  local file=${ENV_FILE:-.env}
  if [ -f "$file" ]; then set -a; . "$file"; set +a; fi
}

# The pg_* tools must have the major version of the server: use those of the postgres container when this
# machine does not have them. PG_CONTAINER chooses the container explicitly.
find_pg_tools() {
  [ -n "${PG_CONTAINER:-}" ] && return
  if pg_dump --version 2>/dev/null | grep -q ' 18\.'; then return; fi
  case "${PGHOST:-127.0.0.1}" in
    127.0.0.1 | localhost) ;;
    *) fail "PGHOST=$PGHOST needs the PostgreSQL 18 client tools on this machine" ;;
  esac
  PG_CONTAINER=$(docker compose --profile db ps -q postgres 2>/dev/null || true)
  [ -n "$PG_CONTAINER" ] || fail "no PostgreSQL 18 tools here and no running postgres: docker compose --profile db up -d"
}

# Connection settings of the migrator role (owner of the schema) of one service.
use_service() {
  case " $SERVICES " in *" $1 "*) ;; *) fail "unknown service \"$1\" (expected: $SERVICES)" ;; esac
  local variable
  variable=$(echo "$1" | tr '[:lower:]' '[:upper:]')_MIGRATOR_PASSWORD
  [ -n "${!variable:-}" ] || fail "$variable is not set (see .env.example)"
  export PGPASSWORD=${!variable} PGDATABASE=$1 PGUSER=$1_migrator
  export PGHOST=${PGHOST:-127.0.0.1} PGPORT=${PGPORT:-${POSTGRES_PORT:-5432}}
}

# pg_tool psql ... : runs a client tool here, or inside the container through its local socket.
pg_tool() {
  if [ -n "${PG_CONTAINER:-}" ]; then
    docker exec -i -e PGPASSWORD -e PGDATABASE -e PGUSER "$PG_CONTAINER" "$@"
  else
    "$@"
  fi
}

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
