# Architecture

Three services that only talk over HTTP or Kafka, never by import:

| Service | Role | Talks to |
| --- | --- | --- |
| `services/payments-api` | public REST API (payers, Mangopay webhook) | Mangopay (HTTP), Kafka (produce) |
| `services/ledger-worker` | builds the ledger from payment events | Kafka (consume, DLQ produce) |
| `services/checkout-client` | TypeScript client used by a front-end (Pact consumer) | payments-api (HTTP) |

Contracts are the single source of truth, in `contracts/`:
`payments-api.yaml` (OpenAPI: the API validates requests with these schemas at runtime),
`mangopay-subset.yaml` (the provider mock), `events/payment-event.schema.json` (Kafka events).

## payments-api: layers

```
http/            Fastify routes + error handler      (only layer that knows Fastify)
  └─> users/, events/      use cases                 (throw ApiError, no HTTP types)
        └─> idempotency/, providers/   adapters/infra (Mangopay client, Kafka publisher, stores)
              └─> domain/   types + pure functions   (no I/O, no framework)
app.ts           composition root: the only file that wires everything
config.ts        the only file that reads process.env (validated at start-up)
contract.ts      loads request schemas from contracts/payments-api.yaml
errors.ts        every error code the API can return (mirrored in the contract)
```

| Folder | Contains | May import |
| --- | --- | --- |
| `domain/` | `User`, `PaymentEvent`, `eventIdOf()` | nothing (Node crypto only) |
| `providers/` | `MangopayClient` (timeout, retry, Idempotency-Key) | `config`, `domain` |
| `idempotency/` | `IdempotencyStore` | nothing |
| `users/` | `UserService`, `UserRepository` | `domain`, `providers`, `idempotency`, `errors` |
| `events/` | `WebhookHandler`, publishers (Kafka / memory / recording) | `domain`, `config`, `errors` |
| `http/` | routes, error handler | everything above, never imported except by `app.ts` |

## Enforced, not just written

- `npm run lint:arch` (dependency-cruiser, `.dependency-cruiser.cjs`): domain is pure, the core never imports HTTP/Fastify, only `app.ts` wires routes, services never import each other, production code never imports tests, no cycles.
- `npm run typecheck`: `strict` + `noUncheckedIndexedAccess`, `noUnusedLocals/Parameters`, `noImplicitReturns`, `noImplicitOverride`.
- `npm run lint`: ESLint (typescript-eslint strict + stylistic, max 40 lines per function, complexity ≤ 10, no `any`) + Prettier.
- All of it runs in CI before the tests; `npm run verify` runs it locally.

## Test pyramid

| Level | Where | What |
| --- | --- | --- |
| Unit | `tests/unit` | config, idempotency store, webhook handler, ledger rules (no server) |
| API / contract | `tests/api`, Postman, Karate | every route and status against the OpenAPI schemas |
| Resilience | `tests/resilience` | WireMock faults: 5xx, 429, timeout, reset; idempotency under concurrency |
| Consumer contract | `tests/contract` | Pact: checkout-client ↔ payments-api |
| Events | `tests/events` | webhook → event (always), Kafka end to end (when `KAFKA_BROKERS` is set) |

Decisions are recorded in `docs/adr/`.
