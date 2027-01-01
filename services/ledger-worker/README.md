# ledger-worker

Consumes `payments.events`, records each event once (by eventId) the credit of each succeeded pay-in and the debit of each succeeded refund (docs/adr/0015-refunds.md), in double entry (docs/adr/0017-double-entry-ledger.md), sends invalid messages to `payments.events.dlq` with the reason. When Kafka or its database is down it tries again; when its consumer cannot go on (right withdrawn, defect in the code) it stops with exit code 1. Read-only view on `:3100` (`/health`, `/stats`, `/entries?resourceId=`, `/totals`, `/balances`). Metrics on `METRICS_PORT` (docs/adr/0018-metrics-and-slo.md). Event contract: `contracts/events/payment-event.schema.json`.

```
src/
├── domain/ledger.ts                       entryFor(): which event moves money · postingsOf(): on which accounts
├── application/                           use-cases/ (process-payment-event.ts, replay-dead-letters.ts) · ports/ (EventValidator, DeadLetterPublisher, DeadLetterQueue, LedgerRepository)
├── infrastructure/                        ajv-event-validator.ts · kafka/ (runtime, DLQ publisher and reader) · persistence/ (memory, PostgreSQL)
├── interface/                             http/ledger-view.ts · cli/dlq-replay.command.ts
└── main/                                  config.ts · worker.ts, dlq-replay.ts (composition roots)
migrations/                                database `ledger` (docs/data/schema.md)
```

Run: `docker compose --profile kafka up` (Redpanda + worker) or `KAFKA_BROKERS=localhost:9092 npm run worker`.

Rejected messages: `npm run dlq:replay` lists them, `npm run dlq:replay -- --send --message <partition>:<offset>` or `--send --all` sends them again ([docs/flows.md](../../docs/flows.md#send-them-again)).
