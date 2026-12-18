# ADR 0008 — Webhook events go through an outbox

Status: accepted (2026-12-18). Changes the "bus down → 503" part of [ADR 0003](0003-events-on-kafka.md).

**Context.** The webhook published on Kafka while Mangopay was waiting. Kafka down meant `503` for every notification,
and Mangopay stops retrying after 3 days. A crash between the dedup and the publication could lose an event or publish
it twice, and the memory of one process knew the duplicates.

**Decision.** The webhook only writes to PostgreSQL. In **one transaction** (port `UnitOfWork`): the receipt
(`webhook_receipts`, its primary key makes a retry a duplicate), the change of the pay-in (from PQL-07) and the event
(`outbox`). A relay inside each API instance then publishes:

1. take a batch of pending rows with `FOR UPDATE SKIP LOCKED`, the oldest of each resource only;
2. publish each one and wait for the acknowledgement of Kafka (`acks=all`);
3. mark the batch published, commit.

| Property | How |
| --- | --- |
| No lost event | the event is committed with the receipt; a row is marked only after Kafka has acknowledged it |
| At least once | relay killed before its commit: PostgreSQL frees the rows, they are sent again. `ledger-worker` ignores an `eventId` it already has (primary key) |
| Order per resource | only the oldest pending event of a resource can be taken, Kafka key = resource id. The order is the one in which the webhooks were stored |
| Several instances | `SKIP LOCKED`: two relays never hold the same row |
| A message Kafka refuses | `attempts` + 1, the least failed go first: it blocks its own resource, not the others |
| Kafka down | one failure per batch, then a pause that doubles up to 5 s |
| Relay cut from the network | `idle_in_transaction_session_timeout` ends its transaction (longest batch + 10 s) |
| SIGTERM | the running batch is finished before the connections close |

The webhook answers `200` when Kafka is down and `503 STORAGE_UNAVAILABLE` when the database is down. The `status`
of the answer keeps its values: `published` now means "stored, is or will be published". `EVENT_BUS_UNAVAILABLE` stays
declared in the contract, the webhook no longer sends it.

**Alternatives rejected.** *Publish, then store*: two systems, no common transaction, so a crash loses or invents an
event. *Change data capture (Debezium)*: the right tool for many tables, but one more system to run here.
*`LISTEN/NOTIFY`* instead of polling: saves 200 ms, needs a permanent connection, and polling stays necessary after a
crash. *Mark each row right after its publication, outside the transaction*: the lock is gone, two instances can
publish the same row.

**Consequences.**

- An event reaches Kafka up to `OUTBOX_POLL_INTERVAL_MS` (200 ms) after the `200`.
- One pool connection per instance is busy while a batch is published. It is the only network call made inside a
  transaction; it is bounded by batch size × `KAFKA_PUBLISH_TIMEOUT_MS`.
- A resource gets one event per batch: a burst on one resource goes out one by one.
- **With `PERSISTENCE=memory` the outbox lives in the process**: an event accepted while Kafka is down is lost if the
  API stops before Kafka is back. Only `postgres` keeps the promise of this ADR.
- Receipts and published events are purged after `WEBHOOK_RETENTION_DAYS` (30, never less than 4: longer than the
  retries of Mangopay). `processed_events` is never purged, so a replayed topic stays a duplicate.
- `GET /ready` still answers `503` when Kafka is down (contract unchanged), although the webhook would work.
- Metrics: `outbox_pending`, `outbox_oldest_age_seconds`, `outbox_published_total`
  ([KPI catalogue](../quality/kpi-catalogue.md)).

Protected by `tests/support/suites/unit-of-work.suite.ts` (memory and PostgreSQL), `tests/persistence/outbox.spec.ts`
and `tests/e2e-persistence/` (Kafka down then up, API killed in the middle of the relay, ledger database down).
