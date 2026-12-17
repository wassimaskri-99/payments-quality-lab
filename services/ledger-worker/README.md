# ledger-worker

Consumes `payments.events`, keeps a ledger (one entry per eventId), sends invalid messages to `payments.events.dlq` with the reason. Read-only view on `:3100` (`/health`, `/stats`, `/entries?resourceId=`). Event contract: `contracts/events/payment-event.schema.json`.

```
src/
├── domain/ledger.ts                       dedup by eventId, stats
├── application/                           use-cases/process-payment-event.ts · ports/ (EventValidator, DeadLetterPublisher)
├── infrastructure/                        ajv-event-validator.ts · kafka/ (runtime, DLQ publisher)
├── interface/http/ledger-view.ts
└── main/worker.ts                         composition root
```

Run: `docker compose --profile kafka up` (Redpanda + worker) or `KAFKA_BROKERS=localhost:9092 npm run worker`.
