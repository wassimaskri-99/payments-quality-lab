# Architecture

Services that only talk over HTTP or Kafka, never by import:

| Service | Role | Talks to |
| --- | --- | --- |
| `services/payments-api` | public REST API (accounts and sessions, payers, card pay-ins, refunds, admin space, Mangopay webhook) | Mangopay (HTTP), Kafka (produce), PostgreSQL (database `payments`), ledger-worker (HTTP `GET /totals`, for the dashboard only) |
| `services/ledger-worker` | builds the ledger from payment events | Kafka (consume, DLQ produce; its command `npm run dlq:replay` does the reverse), PostgreSQL (database `ledger`) |
| `services/checkout-client` | TypeScript client used by a front-end (Pact consumer) | payments-api (HTTP) |
| `apps/checkout-web` | front-end in the browser (Angular): user space `/espace`, admin space `/admin` | payments-api, through checkout-client and `/api` on its own origin |

Contracts are the single source of truth, in `contracts/`:
`payments-api.yaml` (OpenAPI: the API validates requests with these schemas at runtime),
`mangopay-subset.yaml` (the provider mock; `mocks/mangopay` adds what Prism cannot do for the front-end: memory, payment page, notifications), `events/payment-event.schema.json` (Kafka events),
`ledger-view.yaml` (read API of the worker, used by end-to-end tests). `npm run lint:contracts` checks them all.
Operations marked `x-planned-in` are contract-first: written and validated before the code that serves them.

## Clean Architecture (both services)

```
domain/          entities + value objects + pure rules          depends on nothing
application/     use cases, ports (interfaces), DTOs, mappers    depends on domain
infrastructure/  adapters implementing the ports                 Mangopay HTTP, Kafka, ajv, PostgreSQL or memory
interface/       HTTP controllers, presenters, OpenAPI schemas   Fastify lives here only
main/            config + composition root + entry point        the only place that wires concrete classes
```

Dependencies point inwards only:

```mermaid
flowchart LR
  main["main<br/>wires everything"] --> interface["interface<br/>HTTP, command line"]
  main --> infrastructure["infrastructure<br/>Mangopay, Kafka, PostgreSQL"]
  interface --> application["application<br/>use cases and ports"]
  infrastructure --> application
  application --> domain["domain<br/>rules, no dependency"]
```

### payments-api

| Layer | Files | Role |
| --- | --- | --- |
| domain | `payer/payer.ts`, `payer/value-objects.ts` (`PayerId`, `Email`, `PersonName`), `payin/` (`Payin` and its allowed transitions, `PayinId`, `Money` in cents), `payment-event/payment-event.ts`, `account/` (user or admin, `LoginEmail`, `Password`), `refund/refund.ts` (what is left, 23 h limit), `dashboard/alerts.ts`, `shared/domain-error.ts` | a value that exists is valid; `eventIdOf()` makes duplicates detectable |
| application | `use-cases/create-payer.ts`, `get-payer.ts`, `create-payin.ts`, `get-payin.ts` (`once-per-key.ts`: idempotency shared by both creations), `receive-provider-notification.ts`, `relay-outbox.ts`; for a result nobody notified: `settle-payin.ts`, called by `catch-up-payin.ts` and `reconcile-payins.ts`; accounts: `create-account.ts`, `sign-in.ts`, `read-session.ts`, `sign-out.ts`, `change-password.ts`, `sync-admins.ts`, `compare-password.ts` (one limit for every password compared); `ownership.ts` (who sees what); refunds: `create-refund.ts`, `send-refund.ts`, `receive-refund-notification.ts`, `receive-unknown-refund.ts`, `reconcile-refunds.ts`; lists, `read-dashboard.ts`, `watch-dashboard.ts` and `watch-outbox.ts` (for Prometheus); `ports/`: provider (`PaymentProvider`, `PayinProvider`, `RefundProvider`), storage (`UnitOfWork` and its stores, `PendingEvents`, `IdempotencyStore`, `LoginAttempts`, `DashboardFigures`), other services (`PaymentEventPublisher`, `LedgerReader`), system (`Clock`, `IdGenerator`, `PasswordHasher`, `Metrics`); `dto/` (+ `RequestContext`, passed to every use case) + mapper; `application-error.ts` | business flows; no HTTP status, no library |
| infrastructure | `mangopay/` (`MangopayClient`: token, renewed once after a 401 + retries + correlation header, shared by every Mangopay adapter; gateway, PascalCase DTOs, mapper, retry policy), `messaging/` (Kafka / no-op transport, wire message, readiness, relay loop, direct publication in memory mode), `logging/` (email masking), `persistence/` (memory; `postgres/`: pool, transactions, row mappers, error translation), `idempotency/` (the lease algorithm over a small record store), `security/` (scrypt behind a bounded queue), `ledger/` (reads ledger-view), `metrics/` (Prometheus, or nothing without `METRICS_PORT`; counts what each unit of work has stored), `system/` | the outside world behind the ports |
| interface | `http/routes/*`, `http/access.ts` (session, role, other sites; a route without `access` stops the start), `http/session-cookie.ts`, `http/correlation.ts` (X-Request-Id), `http/rate-limits.ts` (a limit for each person or address; a route asks for it with `config.limit`), `http/answer-headers.ts` (security headers of every answer), `http/request-metrics.ts` and `http/metrics-listener.ts` (the metrics, on their own port), `http/presenters/error.presenter.ts` (the only `code -> HTTP status` table), `http/openapi-contract.ts` | request validation from `contracts/payments-api.yaml` |
| main | `config.ts` + `persistence-config.ts` + `accounts-config.ts` + `http-config.ts`, `storage.ts` (memory or PostgreSQL), `background.ts` (outbox relay with PostgreSQL, reconciliation of pay-ins and refunds, purges), `alerts.ts` (warnings in the logs), `container.ts`, `app.ts`, `server.ts` | env validation, wiring, start/stop |

### ledger-worker

`domain/ledger.ts` (which event moves money, and its two postings: pure, [ADR 0017](adr/0017-double-entry-ledger.md)) · `application/use-cases/process-payment-event.ts`, `replay-dead-letters.ts` (what an operator sends again) + ports (`EventValidator`, `DeadLetterPublisher`, `DeadLetterQueue`, `LedgerRepository`) · `infrastructure/` (ajv validator, Kafka runtime, DLQ publisher and reader, `persistence/`: memory or PostgreSQL, dedup by eventId) · `interface/http/ledger-view.ts`, `interface/cli/dlq-replay.command.ts` · `main/config.ts` (env read and validated once) + `main/worker.ts`, `main/dlq-replay.ts`.

### Structured data at each boundary

| Boundary | Type | Example |
| --- | --- | --- |
| HTTP in/out | request body / `PayerView` (JSON, ISO dates) | `CreateUserRequest` from the OpenAPI |
| Use case in/out | command / result DTOs | `CreatePayerCommand`, `CreatePayerResult` |
| Domain | entities + branded value objects | `Payer { id: PayerId, email: Email, createdAt: Date }` |
| Mangopay | PascalCase DTOs, mapped in one place | `MangopayNaturalUserDto` -> `{ providerUserId }` (200 without `Id` = failure) |
| PostgreSQL | row types + one mapper per table | `PayerRow` (snake_case) -> `Payer` ([schema](data/schema.md)) |
| Kafka | `PaymentEventMessage` (JSON Schema) | dates as ISO strings, key = resourceId |

## Flows

What starts each flow, its states, what is stored in which transaction, what happens when Mangopay, PostgreSQL, Kafka or a process
fails, who does it again and which test proves it: [flows.md](flows.md). Three rules hold for all of them:

- Neither the return address nor a notification is believed: only what Mangopay answers to the API ([ADR 0006](adr/0006-card-web-payin.md)).
- A change of status and its event are stored in one transaction, and Mangopay is never called inside one ([ADR 0008](adr/0008-webhook-outbox.md)).
- At least once at every step, once in the ledger: unique constraints absorb what comes twice.

What is measured, promised and watched: [kpi-catalogue.md](quality/kpi-catalogue.md), [slo.md](quality/slo.md), [runbooks](runbooks/README.md), [ADR 0018](adr/0018-metrics-and-slo.md).

Who can call what: [ADR 0014](adr/0014-accounts-sessions-authorisation.md). How often: [ADR 0016](adr/0016-rate-limits-and-headers.md).

## Enforced, not just written

- `npm run lint:arch` (dependency-cruiser, `.dependency-cruiser.cjs`), for every service, a new one included:
  domain depends on nothing, application only on domain, adapters never call controllers, controllers never touch adapters
  (one exception: the test hooks read the recording publisher), nothing imports `main/`, no file beside the layers,
  Fastify only in interface/main, kafkajs and prom-client only in infrastructure, pg only in `infrastructure/persistence/postgres`, no
  development dependency in a service, services never import each other, no cycles. Front-end: the same directions, the pages
  never call the API themselves, only checkout-client comes from `services/`, and it imports nothing.
- `npm run lint` (`eslint.config.mjs`), what no import shows: `process.env` only in `main/`, `fetch` and the storage of the browser only in
  `infrastructure/`, no clock, timer or random value in domain and application.
- `tests/architecture`: a violation is planted for each of these rules, and must be caught. The TypeScript types that repeat a contract by
  hand (checkout-client, the Kafka message on both sides, `GET /totals`) are compared with its schema by the compiler. The states,
  topics, event types, alerts and names of [flows.md](flows.md) are compared with the code, and the alert rules with the metrics that exist.
- `npm run typecheck`: `strict` + `noUncheckedIndexedAccess`, `noUnusedLocals/Parameters`, `noImplicitReturns`, `noImplicitOverride`.
- `npm run lint` again: ESLint (typescript-eslint strict + stylistic, max 40 lines per function, complexity ≤ 10, no `any`) + Prettier.
- All of it runs in CI before the tests; `npm run verify` runs it locally.

## Test pyramid

| Level | Where | What |
| --- | --- | --- |
| Unit | `tests/unit` | domain value objects, use cases with fake ports (provider, publisher, metrics, clock, ids), mappers, config, logs, ledger use case, KPI catalogue ↔ code |
| Architecture | `tests/architecture` | every rule of dependency-cruiser and ESLint about the layers catches its violation; the types that repeat a contract match it; `flows.md` names what the code has |
| API / contract | `tests/integration/api`, Postman, Karate | every route and status against the OpenAPI schemas; X-Request-Id; readiness. Also run against the deployed test environment: nothing here may need WireMock |
| Resilience | `tests/integration/resilience` | WireMock faults: 5xx, 429 and `Retry-After`, 401, unreadable 200, timeout, reset; Kafka unreachable in memory mode; idempotency under concurrency; X-Request-Id sent to Mangopay; invalid input refused before any call to Mangopay |
| Persistence | `tests/persistence` (with `PERSISTENCE=postgres`), `tests/e2e-persistence` (and `KAFKA_BROKERS`: real processes killed or cut from Kafka and PostgreSQL) | a real PostgreSQL: contract suites shared with the in-memory adapters, constraints, roles, migrations, schema ↔ doc, outages, restart and kill of the API |
| Consumer contract | `tests/contract` | Pact: checkout-client ↔ payments-api |
| Front-end | `apps/checkout-web/src/**/*.spec.ts`, `tests/front` | rules and use cases with a fake gateway; browser → API → WireMock: retries, double click, lost answer, payment and its results, accessibility (axe) |
| Events | `tests/integration/events`, `tests/e2e` | webhook → event (always), Kafka end to end (when `KAFKA_BROKERS` is set) |

Decisions are recorded in `docs/adr/`.
