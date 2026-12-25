# payments-api

Public REST API: accounts and sessions (`POST /accounts`, `/session`: docs/adr/0014-accounts-sessions-authorisation.md), payers and card pay-ins on top of Mangopay, and the Mangopay webhook (`GET /hooks/mangopay`) turned into Kafka events (docs/adr/0008-webhook-outbox.md: through an outbox with PostgreSQL, published before the answer in memory). Contract: `contracts/payments-api.yaml`.

```
src/
├── domain/            account/ (Account, LoginEmail, Password) · payer/ (Payer, PayerId, Email, PersonName) · payin/ (Payin, PayinId, Money) · refund/ (docs/adr/0015-refunds.md) · dashboard/ (alerts) · payment-event/ · shared/DomainError
├── application/       use-cases/ · ports/ · dto/ · application-error.ts
├── infrastructure/    mangopay/ · ledger/ (reads ledger-view) · messaging/ · persistence/ · idempotency/ · security/ (scrypt) · metrics/ · system/
├── interface/http/    access.ts (who can use a route) · session-cookie.ts · routes/ · presenters/error.presenter.ts · openapi-contract.ts
└── main/              config.ts · container.ts · storage.ts · background.ts (relay, purges) · app.ts · server.ts
migrations/            database `payments` (docs/data/schema.md)
```

Run: `npm run mock` + `npm run api` (or `docker compose up`). Rules: `docs/architecture.md`.
