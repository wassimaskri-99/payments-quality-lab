#!/usr/bin/env bash
# The checkout front-end with everything it needs: Mangopay mock <- payments-api <- Angular. Ctrl+C stops it all.
# Ports of the lane (PQL_PORT_OFFSET, tests/support/ports.ts), so it never talks to the API of docker compose (:3000).
# With PAYMENTS_API_URL set, only the front-end is started, on that API.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

offset=${PQL_PORT_OFFSET:-0}
api=$((3300 + offset)) prism=$((4010 + offset)) mangopay=$((4030 + offset)) front=$((5173 + offset))
[ -d apps/checkout-web/node_modules ] || npm ci --prefix apps/checkout-web --no-audit --no-fund

set -m # each service gets its own process group, so that its children stop with it
pids=()
finish() { for pid in ${pids[@]+"${pids[@]}"}; do kill -TERM -- "-$pid" 2>/dev/null || true; done; wait; }
trap finish EXIT
trap 'exit 130' INT TERM
free() {
  if curl -s -o /dev/null "http://127.0.0.1:$1"; then echo "FAIL port $1 is already used" >&2; exit 1; fi
}

free "$front"
if [ -z "${PAYMENTS_API_URL:-}" ]; then
  free "$prism"; free "$mangopay"; free "$api"
  node_modules/.bin/prism mock -d contracts/mangopay-subset.yaml -p "$prism" -h 127.0.0.1 >/dev/null &
  pids+=($!)
  MANGOPAY_MOCK_PORT=$mangopay PRISM_PORT=$prism HOOK_URL=http://127.0.0.1:$api/hooks/mangopay \
    node --import tsx mocks/mangopay/server.ts &
  pids+=($!)
  # one admin (admin@example.com). Its password: FRONT_ADMIN_PASSWORD, or a random one shown here, for this run only
  if [ -z "${FRONT_ADMIN_PASSWORD:-}" ]; then
    FRONT_ADMIN_PASSWORD=$(node -p "require('node:crypto').randomBytes(12).toString('base64url')")
    echo "admin space: admin@example.com / $FRONT_ADMIN_PASSWORD"
  fi
  admins=$(FRONT_ADMIN_PASSWORD=$FRONT_ADMIN_PASSWORD node --import tsx -e \
    "import('./tests/front/admin-account.ts').then(m => console.log(m.adminAccounts(process.env.FRONT_ADMIN_PASSWORD)))")
  SESSION_COOKIE_SECURE=0 ADMIN_ACCOUNTS=$admins \
    PORT=$api LOG=off PERSISTENCE=memory MANGOPAY_BASE_URL=http://127.0.0.1:$mangopay \
    RETURN_URL_ORIGINS=http://127.0.0.1:$front,http://localhost:$front \
    node --import tsx services/payments-api/src/main/server.ts &
  pids+=($!)
  export PAYMENTS_API_URL=http://127.0.0.1:$api
  node_modules/.bin/wait-on -t 60000 "tcp:127.0.0.1:$prism" "tcp:127.0.0.1:$mangopay" "http-get://127.0.0.1:$api/health"
fi
echo "front-end http://127.0.0.1:$front -> API $PAYMENTS_API_URL"
npm --prefix apps/checkout-web start -- --port "$front" &
pids+=($!)
wait "$!"
