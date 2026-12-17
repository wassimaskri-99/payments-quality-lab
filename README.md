# Payments Quality Lab

QA portfolio project: a small payments API (`payments-api`) built on top of the **Mangopay** API, with the tests a fintech or bank QA team expects.

| Skill | Where | Status |
| --- | --- | --- |
| OpenAPI / JSON Schema validation | `contracts/`, `tests/support/contract.ts` | ✅ v0.1 |
| Resilience (timeout, retry, idempotency) | `tests/resilience/` + WireMock | ✅ v0.2 |
| Contract testing (Pact) | `services/checkout-client/`, `tests/contract/` | ✅ v0.3 |
| Kafka / event-driven | `services/ledger-worker/`, `tests/events/` | ✅ v0.4 |
| Banking domain (BIAN) | `docs/banking/` | ⏳ week 7 |
| Python (pytest) | `tests-python/` | ⏳ weeks 8-9 |
| Performance (k6 + JMeter) | `perf/` | ⏳ week 10 |
| AI-assisted testing | `docs/AI-WORKFLOW.md` | ⏳ week 11 |

## Repository layout

```
contracts/              OpenAPI (payments-api, Mangopay subset) + JSON Schema of Kafka events  <- single source of truth
services/
  payments-api/         REST API (Clean Architecture: domain / application / infrastructure / interface / main)
  ledger-worker/        Kafka consumer -> ledger + DLQ (same layers)
  checkout-client/      TypeScript client, Pact consumer
tests/
  unit/                 domain, use cases with fake ports, mappers, config (no server)
  integration/          api/ · resilience/ (WireMock faults) · events/ (webhook -> bus)
  contract/             Pact consumer + provider verification
  e2e/                  Kafka end to end (runs when KAFKA_BROKERS is set)
  smoke/                smoke suite run against every deployed environment (TARGET_URL)
  postman/              Postman collection + environment (Newman in CI)
  karate/               Karate (Gherkin) API tests, Maven project
  support/              shared helpers (contract validation, WireMock admin, event helpers)
config/env/             test.env · preprod.env · prod.env (non-secret settings per environment)
scripts/                setup-github.sh (branches, environments, protections)
docs/                   architecture.md · git-workflow.md · adr/ · prompts/
```

## Environments: test, preprod, prod

`develop` → **test** · `release/x.y` → **preprod** · tag `vX.Y.Z` on `main` → **prod** (manual approval). Same pipeline and images; settings in `config/env/`. Smoke tests (`tests/smoke`, `--project=smoke`) run against every deployed environment through `TARGET_URL`. Details: [`docs/git-workflow.md`](docs/git-workflow.md). One-time set-up: `bash scripts/setup-github.sh`.

## Architecture & quality gates

Layers, module rules and test pyramid: [`docs/architecture.md`](docs/architecture.md). Decisions: [`docs/adr/`](docs/adr).
`npm run verify` = typecheck (strict) + ESLint/Prettier + architecture rules (dependency-cruiser) + all tests. CI runs the same gates.

## Coverage and mutation testing

- **Coverage** (`npm run test:coverage`): c8 measures `services/*/src` across the whole Playwright run, including the API and the worker started as `webServer` (they exit on SIGTERM so V8 can write their coverage). CI fails under **90 % of lines** (`.c8rc.json`); HTML report in `reports/coverage/`. Files that only declare types (ports, DTOs) are excluded: TypeScript erases them, there is no line to run. Without `KAFKA_BROKERS` the Kafka code is not run, so the local figure is lower than in CI.
- **Mutation** (`npm run test:mutation`): Stryker mutates `domain/` and `application/` of both services and runs the unit tests against each mutant (`tests/unit/playwright.config.ts`, no server). CI job `mutation` fails under **80 %**; HTML report in `reports/mutation/`.

## Two provider modes

- **mock** (default, CI): a local Mangopay mock served by Prism from `contracts/mangopay-subset.yaml`. No keys needed.
- **sandbox**: the same tests against `https://api.sandbox.mangopay.com` with your own ClientId / API key in `.env`.

## Run

```bash
npm install
npx playwright test            # starts the mock + its own API on :3300 (PORT to change it), runs the tests
# or with Docker
docker compose up --build      # mock + API on http://localhost:3000
docker compose --profile kafka up   # + Redpanda (Kafka) from week 5
```

Playwright uses its own port (3300) so it never reuses a docker compose API on 3000 by mistake: that one runs without test hooks and without WireMock. Postman and Karate keep targeting :3000 (`npm run api` or docker compose).

## Postman / Newman

`tests/postman/payments-api.postman_collection.json` + `tests/postman/local.postman_environment.json`: 12 requests, 19 assertions (status, JSON schema, idempotency replay, 4xx codes, webhook duplicate, response time).

- **Postman app**: File > Import both files, pick the environment "payments-quality-lab local", then *Run collection* (keep the order: requests share `idemKey`, `userId`, `payinId`).
- **CLI**: start the API (`docker compose up` or `npm run mock` + `npm run api`), then `npm run test:postman` (JUnit report in `reports/`). The CI runs it on every push.

## Karate (Gherkin API tests)

`tests/karate/` is a small Maven project: `users.feature` (health, create + replay + 422 + read back, missing key, 4 invalid bodies, 404) and `webhook.feature` (published then duplicate, 3 invalid notifications). Same API, same rules as Postman, written in Gherkin like a banking QA team would.

```bash
# needs Java 17+ and Maven (macOS: brew install openjdk@21 maven); API running on :3000
npm run test:karate                 # or: mvn -f tests/karate/pom.xml test -DbaseUrl=http://127.0.0.1:3000
open tests/karate/target/karate-reports/karate-summary.html
```

## What v0.4 checks — events (Mangopay webhook -> Kafka -> ledger-worker)

- `GET /hooks/mangopay?EventType=&RessourceId=&Date=` (Mangopay's real format; `RessourceId` is their spelling) publishes an event on `payments.events`, key = resource id, value = `contracts/events/payment-event.schema.json`.
- Mangopay retries until it gets a 200 within 2 s, so duplicates are expected: the same notification (also 5 at once) publishes **one** event. Event bus down -> **503** so Mangopay retries, and the retry is not lost.
- `ledger-worker` consumes the topic: schema check, **dedup by eventId**, **poison message -> `payments.events.dlq`** with the reason in a header, and keeps going. Events of one payment keep their order (same key, same partition).
- Without a broker the webhook tests still run (in-memory bus). With `KAFKA_BROKERS` set, the end-to-end Kafka tests run too:

```bash
docker compose --profile kafka up -d redpanda
KAFKA_BROKERS=localhost:9092 npx playwright test
```

## What v0.3 checks — contract testing (Pact)

- `checkout-client` (consumer) records 5 interactions with `payments-api`: create payer, 400 without email, 422 key reused, read payer, 404 unknown payer. This writes `pacts/checkout-client-payments-api.json`.
- The provider test replays that contract against the real `payments-api` (provider states seed data through `/__test/*` hooks, enabled only with `TEST_HOOKS=1`).
- Proof it bites: renaming `providerUserId` in the API makes the provider verification fail (1 pact failure) while all functional tests still pass.
- `npm run test:contract` runs consumer then provider (Playwright project dependencies). `docker compose --profile pact up` starts a local Pact Broker on :9292.

## What v0.2 checks

- **Idempotency**: `POST /users` needs an `Idempotency-Key`; same key + same body = replay (Mangopay called once, even for 5 concurrent calls); same key + other body = 422.
- **Provider faults** injected with **WireMock** in front of the Prism mock: 503 then recovery, always 503, 400 (no retry), 429, slow answers (timeout), connection reset.
- Retries reuse the same Idempotency-Key, so Mangopay can deduplicate too.

## What v0.1 checks

- Every response of `payments-api` is validated with **ajv** against `contracts/payments-api.yaml`.
- Negative cases: missing / invalid email, empty name, **unknown field rejected** (Fastify strips unknown fields by default; the API is configured to reject them, and a test guards it).
- A guard test proves the schema validator is not a no-op.
