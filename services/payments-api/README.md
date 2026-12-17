# payments-api

Public REST API: payers (`POST /users`, `GET /users/{id}`) on top of Mangopay, and the Mangopay webhook (`GET /hooks/mangopay`) turned into Kafka events. Contract: `contracts/payments-api.yaml`.

```
src/
├── domain/            payer/ (Payer, PayerId, Email, PersonName) · payment-event/ · shared/DomainError
├── application/       use-cases/ · ports/ · dto/ · application-error.ts
├── infrastructure/    mangopay/ · messaging/ · persistence/ · idempotency/ · system/
├── interface/http/    routes/ · presenters/error.presenter.ts · openapi-contract.ts
└── main/              config.ts · container.ts · app.ts · server.ts
```

Run: `npm run mock` + `npm run api` (or `docker compose up`). Rules: `docs/architecture.md`.
