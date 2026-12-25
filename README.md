# Payments Quality Lab

QA portfolio project: a small payments API (`payments-api`) built on top of the **Mangopay** API, with the tests a fintech or bank QA team expects.

| Skill | Where | Status |
| --- | --- | --- |
| OpenAPI / JSON Schema validation | `contracts/`, `tests/support/contract.ts` | ✅ v0.1 |
| Resilience (timeout, retry, idempotency) | `tests/integration/resilience/` + WireMock | ✅ v0.2 |
| Contract testing (Pact) | `services/checkout-client/`, `tests/contract/` | ✅ v0.3 |
| Kafka / event-driven | `services/ledger-worker/`, `tests/integration/events/` | ✅ v0.4 |
| SQL: schema, constraints, migrations, transactional outbox, backup/restore | `services/*/migrations/`, `tests/persistence/`, `docs/data/` | ✅ W0d |
| Banking domain (BIAN) | `docs/banking/` | ⏳ week 7 |
| Python (pytest) | `tests-python/` | ⏳ weeks 8-9 |
| Performance (k6 + JMeter) | `perf/` | ⏳ week 10 |
| AI-assisted testing | `docs/AI-WORKFLOW.md` | ⏳ week 11 |

## Repository layout

```
contracts/              OpenAPI (payments-api, Mangopay subset, ledger-view) + JSON Schema of Kafka events  <- single source of truth
services/
  payments-api/         REST API (Clean Architecture: domain / application / infrastructure / interface / main)
  ledger-worker/        Kafka consumer -> ledger + DLQ (same layers)
  checkout-client/      TypeScript client, Pact consumer
apps/
  checkout-web/         checkout front-end (Angular), uses checkout-client
tests/
  unit/                 domain, use cases with fake ports, mappers, config (no server)
  integration/          api/ · resilience/ (WireMock faults) · events/ (webhook -> bus)
  contract/             Pact consumer + provider verification
  persistence/          real PostgreSQL: constraints, roles, migrations, outages, restart (runs when PERSISTENCE=postgres)
  e2e/                  Kafka end to end (runs when KAFKA_BROKERS is set)
  e2e-persistence/      Kafka + PostgreSQL: processes killed, dependencies cut (runs when both are set)
  front/                the front-end in a real browser, on the real chain (own Playwright configuration)
  smoke/                smoke suite run against every deployed environment (TARGET_URL)
  postman/              Postman collection + environment (Newman in CI)
  karate/               Karate (Gherkin) API tests, Maven project
  support/              shared helpers (contract validation, WireMock admin, event helpers)
infra/postgres/         init script: databases and roles
config/env/             test.env · preprod.env · prod.env (non-secret settings per environment)
scripts/                setup-github.sh (branches, environments, protections) · db/ (migrate, backup, restore, restore drill)
docs/                   architecture.md · flows.md · git-workflow.md · adr/ · data/ (schema, backup, personal data) · prompts/
```

## Environments: test, preprod, prod

`develop` → **test** · `release/x.y` → **preprod** · tag `vX.Y.Z` on `main` → **prod** (manual approval). Same pipeline and images; settings in `config/env/`. Smoke tests (`tests/smoke`, `--project=smoke`) run against every deployed environment through `TARGET_URL`. Details: [`docs/git-workflow.md`](docs/git-workflow.md). One-time set-up: `bash scripts/setup-github.sh`.

## Architecture & quality gates

Layers, module rules and test pyramid: [`docs/architecture.md`](docs/architecture.md).
Each flow step by step, with its failures and who repairs them: [`docs/flows.md`](docs/flows.md). Decisions: [`docs/adr/`](docs/adr).
`npm run verify` = typecheck (strict) + ESLint/Prettier + architecture rules (dependency-cruiser) + contracts
(`lint:contracts`) + duplication under 3 % (`lint:dup`, jscpd) + all tests. CI runs the same gates, plus
`scripts/check-images.sh` (images build, start healthy as a non-root user, pass the smoke, Postman and Karate tests on
PostgreSQL, keep their data across a restart, stop cleanly) and `npm run db:restore-drill`.

## Coverage and mutation testing

- **Coverage** (`npm run test:coverage`): c8 measures `services/*/src` across the whole Playwright run, including the API and the worker started as `webServer` (they exit on SIGTERM so V8 can write their coverage). `scripts/coverage-report.mjs` then builds the report: Playwright and tsx compile the same file differently, and `c8 report` would mix the two. CI fails under **90 % of lines** (`.c8rc.json`); HTML report in `reports/coverage/`. Files that only declare types (ports, DTOs) are excluded: TypeScript erases them, there is no line to run. Without `KAFKA_BROKERS` the Kafka code is not run, so the local figure is lower than in CI; the same goes for the PostgreSQL code without `PERSISTENCE=postgres`.
- **Mutation** (`npm run test:mutation`): Stryker mutates `domain/` and `application/` of both services and runs the unit tests against each mutant (`tests/unit/playwright.config.ts`, no server). CI job `mutation` fails under **80 %**; HTML report in `reports/mutation/`.

## Observability: correlation id, logs, health

- Every response carries **`X-Request-Id`**: the client's value when it is a UUID, otherwise a new UUID. The same id is
  in every JSON log line of the request (`requestId`), sent to Mangopay and in the `x-request-id` header of the Kafka
  event ([ADR 0007](docs/adr/0007-correlation-id.md)). Emails are masked in logs (`w***@example.com`); request bodies
  are never logged.
- `GET /health` = liveness (process up). `GET /ready` = readiness: `503 NOT_READY` when the database does not answer
  or is not migrated. Kafka down: still `200` with `PERSISTENCE=postgres` (the outbox absorbs it; the log says `outbox not published`),
  `503` with `memory`.
- A storage failure is logged with its SQLSTATE or network code (`details.reason`), never with the values of the row.
- Metrics: only those of the [KPI catalogue](docs/quality/kpi-catalogue.md) (port `Metrics`; Prometheus in wave 2).
- Quality rules for every PR: [definition of done](docs/quality/definition-of-done.md). Contracts gate:
  `npm run lint:contracts`.

## Configuration (environment variables)

Read and validated once at start-up (`services/*/src/main/`); an invalid value stops the process with a clear message.
Non-secret values per environment: `config/env/*.env`. Secrets (Mangopay keys) only in `.env` or GitHub Environments.

| Variable | Service | Default | Meaning |
| --- | --- | --- | --- |
| `PORT` / `HOST` | payments-api | `3000` / `127.0.0.1` | HTTP listener (Playwright starts its own API on `3300` + offset) |
| `LOG` | payments-api | on | `off` disables the JSON logs |
| `SHUTDOWN_REQUESTS_TIMEOUT_MS` | payments-api | `80000` (100–600000) | On SIGTERM, time left to the running requests; then their connections are cut and the storage and Kafka are closed. Longer than the slowest request (77 s); with the 30 s of the relay, shorter than `stop_grace_period` (120 s) |
| `TEST_HOOKS` | payments-api | `0` | `1` enables `/__test/*` (seeding, event bus switch); without `KAFKA_BROKERS`, events are published on a bus in memory. Never in preprod/prod |
| `TEST_SESSIONS` | payments-api | `0` | `1`, with `TEST_HOOKS=1`: `POST /__test/sessions` gives anybody a session, of an admin too. Set only by the local and CI runs, never in a deployed environment, `test` included |
| `PROVIDER_MODE` | payments-api | `mock` | `mock` (Prism) or `sandbox` (real Mangopay sandbox, needs the keys) |
| `MANGOPAY_BASE_URL` | payments-api | mock: `http://127.0.0.1:4010` | Mangopay base URL |
| `MANGOPAY_CLIENT_ID` / `MANGOPAY_API_KEY` | payments-api | mock values | **Secrets**, required in sandbox mode |
| `PROVIDER_TIMEOUT_MS` | payments-api | `3000` (50–60000) | Timeout of one Mangopay call |
| `PROVIDER_MAX_ATTEMPTS` | payments-api | `3` (1–10) | Calls before giving up (5xx, 429, timeout, network, unreadable answer). A `401` renews the token once and starts one more round |
| `PROVIDER_BACKOFF_MS` | payments-api | `100` (0–10000) | First wait between attempts (doubled each time) |
| `PROVIDER_RETRY_AFTER_MAX_MS` | payments-api | `2000` (0–60000) | Longest wait accepted from the `Retry-After` of a 429 (used instead of the backoff); `0` ignores it. Lengthens the lease below |
| `ADMIN_ACCOUNTS` | payments-api | none: no admin, and a warning | **Secret**. Comma-separated `email=hash`, each hash made by `npm run password:hash`. The only admins there are: one that is removed, or whose hash changes, loses its sessions at the next start ([ADR 0014](docs/adr/0014-accounts-sessions-authorisation.md)) |
| `REFUNDS_ENABLED` | payments-api | `1` | `0`: `POST /admin/payins/{id}/refunds` answers `403`. Closed on the three deployed environments while they use `PERSISTENCE=memory` ([ADR 0015](docs/adr/0015-refunds.md)) |
| `SESSION_TTL_MINUTES` | payments-api | `480` (1–10080) | Life of a session, never prolonged |
| `SESSION_COOKIE_SECURE` | payments-api | `1` | `0` = the session cookie also goes over `http`: this machine only |
| `RETURN_URL_ORIGINS` | payments-api | none: any `http(s)` site | Comma-separated origins (`https://shop.example.com,http://localhost:5173`) a payer may be sent back to; another `returnUrl` gets `400` ([ADR 0006](docs/adr/0006-card-web-payin.md)) |
| `KAFKA_BROKERS` | both | API: none (development only: events wait in the outbox with `postgres`, go nowhere with `memory`) · worker: `localhost:9092` | Comma-separated brokers |
| `KAFKA_TOPIC` | both | `payments.events` | Topic of payment events (the DLQ is `<topic>.dlq`) |
| `KAFKA_TOPIC_PREFIX` | both | none | Prefix of the topic, and of the worker's consumer group (`[a-zA-Z0-9._-]`, 40 max): runs sharing one broker stay apart |
| `KAFKA_PUBLISH_TIMEOUT_MS` | payments-api | `1500` (100–30000) | Publish timeout, also the `/ready` deadline |
| `KAFKA_GROUP` | ledger-worker | `ledger-worker` | Consumer group |
| `WORKER_PORT` / `WORKER_HOST` | ledger-worker | `3100` / `127.0.0.1` | ledger-view HTTP listener |
| `LEDGER_URL` | payments-api | none | Address of ledger-view, for `GET /admin/dashboard` (one try of 2 s). Not set or down: the dashboard answers without the comparison, with the alert `LEDGER_UNAVAILABLE` |
| `PERSISTENCE` | both | `memory` | `memory` (lost at each restart; Kafka down → webhook `503`) or `postgres` (durable outbox; Kafka down → webhook `200`) |
| `DB_HOST` / `DB_PORT` | both | `127.0.0.1` / `5432` | PostgreSQL server |
| `DB_NAME` / `DB_USER` | both | API: `payments` / `payments_app` · worker: `ledger` / `ledger_app` | Database and role (DML only) |
| `DB_PASSWORD` | both | none | **Secret**, required with `postgres`. docker compose fills it from `PAYMENTS_APP_PASSWORD` and `LEDGER_APP_PASSWORD` |
| `DB_POOL_MAX` | payments-api | `10` (2–100) | Connections per process; the outbox relay uses one while it publishes |
| `DB_CONNECT_TIMEOUT_MS` | payments-api | `2000` (50–30000) | Wait for a connection (new, or free in the pool) |
| `DB_QUERY_TIMEOUT_MS` | both | `2000` (50–30000) | Longest statement, then `503 STORAGE_UNAVAILABLE` |
| `IDEMPOTENCY_LEASE_MS` | payments-api | slowest provider call + 5 s (70000) | How long a running request keeps its key; cannot be shorter than the slowest provider call |
| `IDEMPOTENCY_WAIT_MS` | payments-api | `10000` (0–60000) | Wait for a running request with the same key, then 409 |
| `IDEMPOTENCY_TTL_HOURS` | payments-api | `24` (1–720) | How long a response can be replayed |
| `IDEMPOTENCY_PURGE_INTERVAL_MS` | payments-api | `3600000` (100–86400000) | Time between two purges (expired keys, old receipts and published events) |
| `PAYIN_RECONCILE_INTERVAL_MS` | payments-api | `300000` (100–86400000) | Pause between two passes that read at Mangopay the pay-ins left without a result, 20 minutes to 7 days old, 100 per pass at most ([ADR 0013](docs/adr/0013-payin-reconciliation.md)). The same for refunds, from 5 minutes; one without an id at Mangopay is asked again with the same key during 23 hours only ([ADR 0015](docs/adr/0015-refunds.md)) |
| `OUTBOX_POLL_INTERVAL_MS` | payments-api | `200` (10–60000) | Pause of the outbox relay when there is nothing to publish |
| `OUTBOX_BATCH_SIZE` | payments-api | `20` (1–100) | Events published in one transaction |
| `WEBHOOK_RETENTION_DAYS` | payments-api | `30` (4–365) | Life of webhook receipts and published events; longer than the retries of Mangopay (3 days) |
| `POSTGRES_PASSWORD`, `PAYMENTS_*_PASSWORD`, `LEDGER_*_PASSWORD` | docker compose, db scripts | none | **Secrets** of the five database roles, in `.env` (names in `.env.example`) |
| `POSTGRES_PORT` | docker compose, db scripts | `5432` | Port of PostgreSQL on this machine |
| `BACKUP_DIR` / `BACKUP_UID` / `BACKUP_GID` | docker compose, db scripts | `./backups` / `1000` / `1000` | Where backups go, and their owner |
| `API_KAFKA_BROKERS` | docker compose | none | Passed to the API container as `KAFKA_BROKERS` |
| `PQL_PORT_OFFSET` | tests | `0` | Lane of a parallel run, multiple of 1000 up to 10000: moves every test port (see below) |
| `MANGOPAY_PLATFORM_WALLET_ID` | payments-api | `wlt_m_platform` in mock mode, none in sandbox | Wallet credited by pay-ins ([ADR 0006](docs/adr/0006-card-web-payin.md)). Not set in sandbox: `POST /payins` answers 502, the rest works |

## Two provider modes

- **mock** (default, CI): a local Mangopay mock served by Prism from `contracts/mangopay-subset.yaml`. No keys needed.
- **sandbox**: the same tests against `https://api.sandbox.mangopay.com` with your own ClientId / API key in `.env`.

## Run

```bash
npm install
npx playwright test            # starts the mock + its own API on :3300, runs the tests
# or with Docker
docker compose up --build      # mock + API on http://localhost:3000
docker compose --profile kafka up   # + Redpanda (Kafka) from week 5
```

Playwright uses its own ports so it never reuses a docker compose API (3000) or worker (3100) by mistake: those run
without test hooks and without WireMock. Postman and Karate keep targeting :3000 (`npm run api` or docker compose).

### Several runs at once (parallel lanes)

Each worktree runs its own copy of the stack. `PQL_PORT_OFFSET` moves every port; all lanes share one Kafka broker,
so lane *n* also gets the topic prefix `laneN.` (topic `laneN.payments.events`, group `laneN.ledger-worker`).

| Lane | `PQL_PORT_OFFSET` | API | worker | Prism | WireMock | Mangopay mock | front |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | `0` (default) | 3300 | 3400 | 4010 | 4020 | 4030 | 5173 |
| 1 | `1000` | 4300 | 4400 | 5010 | 5020 | 5030 | 6173 |
| *n* | `n × 1000` (n ≤ 10) | 3300 + offset | 3400 + offset | 4010 + offset | 4020 + offset | 4030 + offset | 5173 + offset |

```bash
PQL_PORT_OFFSET=1000 KAFKA_BROKERS=localhost:9092 npx playwright test   # lane 1, next to lane 0
```

Two lanes must never use the same offset: `reuseExistingServer` would make the second one test the first one's servers.

## Database (PostgreSQL)

Schema, constraints and their reasons: [`docs/data/schema.md`](docs/data/schema.md) (checked against the migrated
database by a test). Decisions: [ADR 0009](docs/adr/0009-idempotency-lease.md),
[ADR 0008](docs/adr/0008-webhook-outbox.md), [ADR 0010](docs/adr/0010-postgresql-access.md). Personal data: [`docs/data/personal-data.md`](docs/data/personal-data.md).

```bash
# once: in .env, PERSISTENCE=postgres and the five passwords (names in .env.example), e.g. openssl rand -hex 24 for each
docker compose --profile db up -d --build   # API + PostgreSQL + daily backup
npm run db:migrate          # both databases: backup, then pending migrations; /ready is 503 until this is done
npm run db:seed             # 8 payers, 12 pay-ins, a refund and their events; DEMO_PASSWORD=... to sign in as them (docs/data/seed.md)
npm run db:migrate:down     # rolls back the last migration of payments (db:migrate:down:ledger for the ledger)
npm run db:backup           # both databases, into ./backups
npm run db:restore -- payments backups/payments-<date>.dump   # docs/data/backup.md
npm run db:restore-drill    # proves that a backup can be restored (throw-away containers)

PERSISTENCE=postgres npx playwright test   # every test on PostgreSQL + tests/persistence (Docker needed)
```

Start again from nothing (**deletes the local data**): `docker compose --profile db down -v`, then the first two commands.

The tests start their own PostgreSQL (Testcontainers, port 5440 + lane offset, random passwords): they never use the
database of docker compose. Each test worker gets its own database.

## Accounts

`POST /accounts` signs up: the payer at Mangopay and the account to sign in with, stored together
([ADR 0014](docs/adr/0014-accounts-sessions-authorisation.md)). The password (12 to 128 characters) is only stored as a salted
scrypt hash. At most 2 hashes run and 20 wait per process, then `429`.
`POST /session` signs in and sets the cookie `session` (opaque token, `HttpOnly; Secure; SameSite=Lax`); `GET /session` says who is
signed in, `DELETE /session` signs out. 10 attempts per e-mail in 15 minutes, then `429`. Admins only come from
`ADMIN_ACCOUNTS`. `GET /users/{id}`, `POST /payins` and `GET /payins/{id}` need a session (**breaking**, PQL-23): a user only reaches its own payer and
pay-ins, those of somebody else answer like unknown ones; an admin reads everything and cannot pay. `/health`, `/ready` and
the webhook stay open. `GET /payins` lists the pay-ins of the person; `GET /admin/payins` (filters), `/admin/payins/{id}` and
`/admin/payers` are for the admins, like `GET /admin/dashboard`: totals of a period, operations without a result, comparison with the
ledger and alerts. `POST /admin/payins/{id}/refunds` gives money back
([ADR 0015](docs/adr/0015-refunds.md)): stored before Mangopay is asked, never above the pay-in, and `CREATED` as long as the result
is unknown. Pages follow each other with `nextCursor`; an unknown query parameter is refused. Each route declares who can use it (`config.access`), or the API does not start. The tests open their
sessions with `tests/support/sessions.ts`, without a password (`POST /__test/sessions`, only with
`TEST_HOOKS=1` and `TEST_SESSIONS=1`). No deployed environment has it: with `TARGET_URL`, users sign up and sign in like anybody, and
the tests tagged `@test-session` (an admin, a payer of `POST /users`) are not run.

```bash
read -rs P && printf %s "$P" | npm run -s password:hash; unset P   # the hash of a password, typed without echo
```

## Postman / Newman

`tests/postman/payments-api.postman_collection.json` + `tests/postman/local.postman_environment.json`: 41 requests, 57 assertions, + 13 requests and 17 assertions (Kafka down, admin) when `persistence` is set (54 and 74 in all) (status, JSON schema, idempotency replay, 4xx codes incl. unreadable bodies, webhook duplicate, readiness, X-Request-Id, response time).

- **Postman app**: File > Import both files, pick the environment "payments-quality-lab local", then *Run collection* (keep the order: requests share `idemKey`, `userId`, `payinId`).
- **CLI**: start the API (`docker compose up` or `npm run mock` + `npm run api`), then `npm run test:postman` (JUnit report in `reports/`). With the Kafka outage: start the API with `TEST_HOOKS=1`, add `-- --env-var persistence=memory` (or `postgres`, like the API). The CI runs both modes on every push.

## Checkout front-end

`apps/checkout-web` (Angular 22) registers a payer, starts a card payment and shows its result. Details: [its README](apps/checkout-web/README.md).

```bash
npm run front        # Mangopay mock + API on :3300 + front-end on http://127.0.0.1:5173 (Ctrl+C stops everything)
PAYMENTS_API_URL=http://127.0.0.1:3000 npm run front    # only the front-end, on an API already running
# (with the mock of docker compose, the payment page does not exist: Prism only knows the contract)
npm run test:front   # unit tests, then a browser on the real chain (once: npx playwright install chromium)
```

## Karate (Gherkin API tests)

`tests/karate/` is a Maven project that covers the whole API from A to Z: 175 scenarios by default (health, correlation, accounts and sessions, payers, validation, unreadable bodies, idempotency, webhook, Kafka down, dashboard, client journey), 14 on refunds (`npm run test:karate:refunds`), 29 `@resilience` scenarios (Mangopay faults through WireMock), 7 `@kafka` scenarios (webhook -> Kafka -> ledger, a payment and its refund to the cent) and 18 `@outage` scenarios (PostgreSQL cut: 503 everywhere, then everything works again). Every answer is also compared with the contract: an undeclared status or a missing `X-Request-Id` fails the run. Response schemas are read from `contracts/*.yaml`, never copied. Feature files say *what* is checked; the Java `support` package (with its own JUnit tests) says *how*. Details: [tests/karate/README.md](tests/karate/README.md).

```bash
# needs Java 17+ and Maven (macOS: brew install openjdk@21 maven); the script starts and stops what it needs
npm run test:karate                 # API + Prism mock (PERSISTENCE=postgres for a real database)
npm run test:karate:resilience      # + WireMock fault injection
npm run test:karate:kafka           # + ledger-worker on a broker (KAFKA_BROKERS, default localhost:9092)
npm run test:karate:outage          # both services on a PostgreSQL that is cut (Docker, and a broker)
mvn -B -f tests/karate/pom.xml test -DbaseUrl=http://127.0.0.1:3000   # an API already running (+ -Dpersistence=memory|postgres with TEST_HOOKS=1 TEST_SESSIONS=1)
open reports/karate/index.html      # dashboard of the five suites, written after each run (npm run karate:dashboard)
open tests/karate/target/karate-reports/karate-summary.html
```

## What v0.4 checks — events (Mangopay webhook -> Kafka -> ledger-worker)

- `GET /hooks/mangopay?EventType=&RessourceId=&Date=` (Mangopay's real format; `RessourceId` is their spelling) publishes an event on `payments.events`, key = resource id, value = `contracts/events/payment-event.schema.json`.
- Mangopay retries until it gets a 200 within 2 s, so duplicates are expected: the same notification (also 5 at once) publishes **one** event.
- **No `200` before the event is safe** ([ADR 0008](docs/adr/0008-webhook-outbox.md)). `PERSISTENCE=memory`: published on Kafka before the answer; Kafka down -> **503 EVENT_BUS_UNAVAILABLE**, Mangopay retries.
- `PERSISTENCE=postgres`, **transactional outbox**: the notification and its event are stored in one transaction, then a relay publishes it. Kafka down -> still **200**, published when Kafka is back. Database down -> **503** so Mangopay retries, and the retry is not lost.
- `ledger-worker` consumes the topic: schema check, **dedup by eventId**, **poison message -> `payments.events.dlq`** with the reason in a header, and keeps going; `npm run dlq:replay` lists what is there and sends it again ([how](docs/flows.md#send-them-again)). A pay-in is credited **once**, even when two different events say it succeeded. The ledger is append-only: PostgreSQL refuses `UPDATE` and `DELETE` to the worker. Events of one payment keep their order (same key, same partition).
- Without a broker the webhook tests still run (in-memory bus). With `KAFKA_BROKERS` set, the end-to-end Kafka tests run too:

```bash
docker compose --profile kafka up -d redpanda
KAFKA_BROKERS=localhost:9092 npx playwright test
KAFKA_BROKERS=localhost:9092 PERSISTENCE=postgres npx playwright test   # + outages: Kafka, PostgreSQL, killed API
```

## What v0.3 checks — contract testing (Pact)

- `checkout-client` (consumer) records 5 interactions with `payments-api`: create payer, 400 without email, 422 key reused, read payer, 404 unknown payer. This writes `pacts/checkout-client-payments-api.json`.
- The provider test replays that contract against the real `payments-api` (provider states seed data through `/__test/*` hooks, enabled only with `TEST_HOOKS=1`).
- Proof it bites: renaming `providerUserId` in the API makes the provider verification fail (1 pact failure) while all functional tests still pass.
- `npm run test:contract` runs consumer then provider (Playwright project dependencies). `docker compose --profile pact up` starts a local Pact Broker on :9292.

## What v0.2 checks

- **Idempotency**: `POST /users` needs an `Idempotency-Key`; same key + same body = replay (Mangopay called once, even for 20 concurrent calls); same key + other body = 422; first request still running after `IDEMPOTENCY_WAIT_MS` = 409 + `Retry-After`.
- **Provider faults** injected with **WireMock** in front of the Prism mock: 503 then recovery, always 503, 400 (no retry), 401 (token renewed once), 429 with or without `Retry-After`, 200 that cannot be used (invalid JSON, no `Id`), slow answers (timeout), connection reset.
- Retries carry the same key to Mangopay. When it answers `409` (already processed), the original answer is read and used:
  a payer created just before a timeout is not lost ([ADR 0012](docs/adr/0012-mangopay-idempotency.md)).

## What v0.1 checks

- Every response of `payments-api` is validated with **ajv** against `contracts/payments-api.yaml`.
- Negative cases: missing / invalid email, empty name, **unknown field rejected** (Fastify strips unknown fields by default; the API is configured to reject them, and a test guards it).
- A guard test proves the schema validator is not a no-op.
