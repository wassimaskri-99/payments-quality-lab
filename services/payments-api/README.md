# payments-api

Public REST API: payers (`POST /users`, `GET /users/{id}`) on top of Mangopay, and the Mangopay webhook (`GET /hooks/mangopay`) turned into Kafka events (docs/adr/0008-webhook-outbox.md: through an outbox with PostgreSQL, published before the answer in memory). Contract: `contracts/payments-api.yaml`.

```
src/
├── domain/            payer/ (Payer, PayerId, Email, PersonName) · payin/ (Payin, PayinId, Money) · payment-event/ · shared/DomainError
├── application/       use-cases/ · ports/ · dto/ · application-error.ts
├── infrastructure/    mangopay/ · messaging/ · persistence/ · idempotency/ · metrics/ · system/
├── interface/http/    routes/ · presenters/error.presenter.ts · openapi-contract.ts
└── main/              config.ts · container.ts · storage.ts · background.ts (relay, purges) · app.ts · server.ts
migrations/            database `payments` (docs/data/schema.md)
```

Run: `npm run mock` + `npm run api` (or `docker compose up`). Rules: `docs/architecture.md`.
