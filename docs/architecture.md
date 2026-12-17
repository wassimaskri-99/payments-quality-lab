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

## Clean Architecture (both services)

```
domain/          entities + value objects + pure rules          depends on nothing
application/     use cases, ports (interfaces), DTOs, mappers    depends on domain
infrastructure/  adapters implementing the ports                 Mangopay HTTP, Kafka, ajv, in-memory stores
interface/       HTTP controllers, presenters, OpenAPI schemas   Fastify lives here only
main/            config + composition root + entry point        the only place that wires concrete classes
```

Dependencies point inwards only: `main -> interface / infrastructure -> application -> domain`.

### payments-api

| Layer | Files | Role |
| --- | --- | --- |
| domain | `payer/payer.ts`, `payer/value-objects.ts` (`PayerId`, `Email`, `PersonName`), `payment-event/payment-event.ts`, `shared/domain-error.ts` | a value that exists is valid; `eventIdOf()` makes duplicates detectable |
| application | `use-cases/create-payer.ts`, `get-payer.ts`, `receive-provider-notification.ts`; `ports/` (`PaymentProvider`, `PayerRepository`, `IdempotencyStore`, `PaymentEventPublisher`, `Clock`, `IdGenerator`); `dto/` + mapper; `application-error.ts` | business flows; no HTTP status, no library |
| infrastructure | `mangopay/` (gateway, PascalCase DTOs, mapper, retry policy), `messaging/` (Kafka / no-op transport, wire message), `persistence/`, `idempotency/`, `system/` | the outside world behind the ports |
| interface | `http/routes/*`, `http/presenters/error.presenter.ts` (the only `code -> HTTP status` table), `http/openapi-contract.ts` | request validation from `contracts/payments-api.yaml` |
| main | `config.ts`, `container.ts`, `app.ts`, `server.ts` | env validation, wiring, start/stop |

### ledger-worker

`domain/ledger.ts` (dedup by eventId) · `application/use-cases/process-payment-event.ts` + ports (`EventValidator`, `DeadLetterPublisher`) · `infrastructure/` (ajv validator, Kafka runtime, DLQ publisher) · `interface/http/ledger-view.ts` · `main/worker.ts`.

### Structured data at each boundary

| Boundary | Type | Example |
| --- | --- | --- |
| HTTP in/out | request body / `PayerView` (JSON, ISO dates) | `CreateUserRequest` from the OpenAPI |
| Use case in/out | command / result DTOs | `CreatePayerCommand`, `CreatePayerResult` |
| Domain | entities + branded value objects | `Payer { id: PayerId, email: Email, createdAt: Date }` |
| Mangopay | PascalCase DTOs, mapped in one place | `MangopayNaturalUserDto` -> `{ providerUserId }` (200 without `Id` = failure) |
| Kafka | `PaymentEventMessage` (JSON Schema) | dates as ISO strings, key = resourceId |

## Enforced, not just written

- `npm run lint:arch` (dependency-cruiser, `.dependency-cruiser.cjs`): domain depends on nothing, application only on domain, adapters never call controllers, controllers never touch adapters, nothing imports `main/`, Fastify only in interface/main, kafkajs only in infrastructure, services never import each other, no cycles.
- `npm run typecheck`: `strict` + `noUncheckedIndexedAccess`, `noUnusedLocals/Parameters`, `noImplicitReturns`, `noImplicitOverride`.
- `npm run lint`: ESLint (typescript-eslint strict + stylistic, max 40 lines per function, complexity ≤ 10, no `any`) + Prettier.
- All of it runs in CI before the tests; `npm run verify` runs it locally.

## Test pyramid

| Level | Where | What |
| --- | --- | --- |
| Unit | `tests/unit` | domain value objects, use cases with fake ports (provider, publisher, clock, ids), mappers, config, ledger use case |
| API / contract | `tests/api`, Postman, Karate | every route and status against the OpenAPI schemas |
| Resilience | `tests/resilience` | WireMock faults: 5xx, 429, timeout, reset; idempotency under concurrency |
| Consumer contract | `tests/contract` | Pact: checkout-client ↔ payments-api |
| Events | `tests/events` | webhook → event (always), Kafka end to end (when `KAFKA_BROKERS` is set) |

Decisions are recorded in `docs/adr/`.
