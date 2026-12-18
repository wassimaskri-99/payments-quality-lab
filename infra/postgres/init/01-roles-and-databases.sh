#!/usr/bin/env bash
# Run once by the postgres image, on an empty data volume. One database per service, each with two roles:
#   <service>_migrator  owns the schema `app` (DDL: migrations, backups)
#   <service>_app       what the service uses at runtime: only the rights each migration grants (DML, no DDL)
# No role can connect to the database of the other service. Passwords come from the environment and are read
# by psql itself (\getenv): never on a command line, never in a log.
set -euo pipefail

create_service() {
  local service=$1 migrator_password=$2 app_password=$3
  MIGRATOR_PASSWORD="$migrator_password" APP_PASSWORD="$app_password" \
    psql -X -q -v ON_ERROR_STOP=1 -v service="$service" -v migrator="${service}_migrator" -v app="${service}_app" \
    --username "$POSTGRES_USER" --dbname postgres <<'SQL'
\getenv migrator_password MIGRATOR_PASSWORD
\getenv app_password APP_PASSWORD
CREATE ROLE :"migrator" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'migrator_password';
CREATE ROLE :"app" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'app_password';
CREATE DATABASE :"service" OWNER :"migrator";
REVOKE ALL ON DATABASE :"service" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"service" TO :"app";
\connect :"service"
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA app AUTHORIZATION :"migrator";
GRANT USAGE ON SCHEMA app TO :"app";
SQL
}

# all of them before creating anything. The image never runs this script again on the same volume: after a
# failure the healthcheck stays red, fix .env then `docker compose --profile db down -v`.
for name in PAYMENTS_MIGRATOR_PASSWORD PAYMENTS_APP_PASSWORD LEDGER_MIGRATOR_PASSWORD LEDGER_APP_PASSWORD; do
  [ -n "${!name:-}" ] || { echo "ERROR $name is not set (see .env.example)" >&2; exit 1; }
done
create_service payments "$PAYMENTS_MIGRATOR_PASSWORD" "$PAYMENTS_APP_PASSWORD"
create_service ledger "$LEDGER_MIGRATOR_PASSWORD" "$LEDGER_APP_PASSWORD"
# "terse": without the DETAIL line, which repeats the refused row (names, emails) in the server log
psql -X -q -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -c "ALTER SYSTEM SET log_error_verbosity = 'terse'" \
  -c 'REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC'
