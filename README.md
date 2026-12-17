# Payments Quality Lab

QA portfolio project: a small payments API (`payments-api`) built on top of the **Mangopay** API, with the tests a fintech or bank QA team expects.

| Skill | Where | Status |
| --- | --- | --- |
| OpenAPI / JSON Schema validation | `contracts/`, `tests/support/contract.ts` | ✅ v0.1 |
| Resilience (timeout, retry, idempotency) | `tests/resilience/` + WireMock | ✅ v0.2 |
| Contract testing (Pact) | `services/checkout-client/`, `tests/contract/` | ✅ v0.3 |
| Kafka / event-driven | `tests/events/` | ⏳ weeks 5-6 |
| Banking domain (BIAN) | `docs/banking/` | ⏳ week 7 |
| Python (pytest) | `tests-python/` | ⏳ weeks 8-9 |
| Performance (k6 + JMeter) | `perf/` | ⏳ week 10 |
| AI-assisted testing | `docs/AI-WORKFLOW.md` | ⏳ week 11 |

## Two provider modes

- **mock** (default, CI): a local Mangopay mock served by Prism from `contracts/mangopay-subset.yaml`. No keys needed.
- **sandbox**: the same tests against `https://api.sandbox.mangopay.com` with your own ClientId / API key in `.env`.

## Run

```bash
npm install
npx playwright test            # starts the mock + the API, runs the tests
# or with Docker
docker compose up --build      # mock + API on http://localhost:3000
docker compose --profile kafka up   # + Redpanda (Kafka) from week 5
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
