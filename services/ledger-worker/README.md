# ledger-worker

Consumes `payments.events`, records each event once (by eventId) the credit of each succeeded pay-in and the debit of each succeeded refund (docs/adr/0015-refunds.md), sends invalid messages to `payments.events.dlq` with the reason. When Kafka or its database is down it tries again; when its consumer cannot go on (right withdrawn, defect in the code) it stops with exit code 1. Read-only view on `:3100` (`/health`, `/stats`, `/entries?resourceId=`, `/totals`). Event contract: `contracts/events/payment-event.schema.json`.

```
src/
├── domain/ledger.ts                       entryFor(): which event moves money
├── application/                           use-cases/process-payment-event.ts · ports/ (EventValidator, DeadLetterPublisher, LedgerRepository)
├── infrastructure/                        ajv-event-validator.ts · kafka/ (runtime, DLQ publisher) · persistence/ (memory, PostgreSQL)
├── interface/http/ledger-view.ts
└── main/                                  config.ts · worker.ts (composition root)
migrations/                                database `ledger` (docs/data/schema.md)
```

Run: `docker compose --profile kafka up` (Redpanda + worker) or `KAFKA_BROKERS=localhost:9092 npm run worker`.
