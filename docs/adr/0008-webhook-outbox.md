# ADR 0008 — Webhook events go through an outbox (durable only with `PERSISTENCE=postgres`)

Status: accepted (2026-12-18). With PostgreSQL, changes the "bus down → 503" part of
[ADR 0003](0003-events-on-kafka.md).

**Context.** The webhook published on Kafka while Mangopay was waiting. Kafka down meant `503` for every notification,
and Mangopay stops retrying after 3 days. A crash between the dedup and the publication could lose an event or publish
it twice, and the memory of one process knew the duplicates.

**The rule.** The webhook answers `200` only when the event can no longer be lost. How depends on `PERSISTENCE`:

| | `postgres` | `memory` (default, and the deployed environments today) |
| --- | --- | --- |
| Where the event goes | outbox in PostgreSQL, then Kafka by the relay | straight to Kafka, before the answer; no outbox, no relay |
| Kafka down: webhook | `200`, published when Kafka is back | `503 EVENT_BUS_UNAVAILABLE`, nothing kept: Mangopay retries |
| Kafka down: `GET /ready` | `200`: the outbox absorbs the outage | `503 NOT_READY` |
| Database down | `503 STORAGE_UNAVAILABLE` (webhook), `503` (`/ready`) | no database |
| No `KAFKA_BROKERS` (development only) | `200`, the event waits: no relay runs until a broker is set (PQL-48; before, it was marked published and lost) | `200`, the event goes nowhere |
| API restarted | nothing lost, duplicates still known | nothing accepted is lost; duplicates forgotten, absorbed by `eventId` in the consumers |

**Decision with PostgreSQL.** The webhook only writes to PostgreSQL. In **one transaction** (port `UnitOfWork`): the receipt
(`webhook_receipts`, its primary key makes a retry a duplicate), the change of the pay-in (from PQL-07) and the event
(`outbox`). A relay inside each API instance then publishes:

1. take a batch of pending rows with `FOR UPDATE SKIP LOCKED`, the oldest of each resource only;
2. publish each one and wait for the acknowledgement of Kafka (`acks=all`);
3. mark the batch published, commit.

| Property | How |
| --- | --- |
| No lost event | the event is committed with the receipt; a row is marked only after Kafka has acknowledged it |
| At least once | relay killed before its commit, or acknowledgement of Kafka lost or too late: PostgreSQL frees the rows, they are sent again. One attempt = one request to Kafka (no retry inside kafkajs), and an attempt given up before it sends never sends. One given up *while* it sends can still arrive late, so a slow Kafka can show an old event again after a newer one: consumers must deduplicate by `eventId`. `ledger-worker` ignores an `eventId` it already has (primary key) |
| Order per resource | only the oldest pending event of a resource can be taken, Kafka key = resource id. A lock per resource, kept until the commit, makes the order of the outbox the order of the commits |
| Several instances | `SKIP LOCKED`: two relays never hold the same row |
| A message Kafka refuses | `attempts` + 1, the least failed go first: it blocks its own resource; the others wait 5 s at most. Logged each time with its `eventId`, its resource, its number of tries, since when it waits and its `X-Request-Id`; [what an operator does](../flows.md#an-event-that-kafka-always-refuses) |
| Kafka down | one failure per batch, then a pause that doubles up to 5 s (no doubling when the batch has published something) |
| Relay cut from the network | `idle_in_transaction_session_timeout` ends its transaction (longest batch + 10 s) |
| SIGTERM | the running batch is finished before the connections close (30 s at worst, after the last requests: 77 s at worst, cut at 80 s by `SHUTDOWN_REQUESTS_TIMEOUT_MS`; `stop_grace_period` 120 s) |

The `status` of the answer keeps its values: `published` means "accepted for publication" (with `memory`: already
published). `EVENT_BUS_UNAVAILABLE` is sent with `memory` only.

**No broker.** Both modes log a warning at start-up. With PostgreSQL the outbox then only grows, since the purge deletes published events
only: accepted, for development. With `TEST_HOOKS=1` the relay runs on the bus in memory, which plays Kafka for the tests: there, events are marked
published and go nowhere.

**Decision with memory.** The same use case runs on another adapter of the `Outbox` port, `DirectOutbox`, which publishes
at once. If Kafka does not acknowledge within `KAFKA_PUBLISH_TIMEOUT_MS`, the receipt is undone and the answer is `503`.
Notifications on the same resource go one after the other, the others do not wait for them. An outbox in the memory of
the process was tried and rejected: an event accepted during an outage was lost by a restart, after its `200`.
Limits: sends go one at a time and the deadline includes the wait, so a large burst can get some `503` from a healthy
Kafka; a notification that waits for an identical one can be answered after the 2 s of Mangopay. Both end in a retry.

**One credit per pay-in.** The ledger has its own guard: the unique index `uq_ledger_entries_payin_credit`. When two
different events say that the same pay-in succeeded, both are stored in `processed_events`, only the first one creates a
credit, and the worker logs the other one.

**Alternatives rejected.** *Publish, then store*: two systems, no common transaction, so a crash loses or invents an
event. *Change data capture (Debezium)*: the right tool for many tables, but one more system to run here.
*`LISTEN/NOTIFY`* instead of polling: saves 200 ms, needs a permanent connection, and polling stays necessary after a
crash. *Mark each row right after its publication, outside the transaction*: the lock is gone, two instances can
publish the same row.

**Consequences with PostgreSQL.**

- An event reaches Kafka up to `OUTBOX_POLL_INTERVAL_MS` (200 ms) after the `200`.
- One pool connection per instance is busy while a batch is published. It is the only network call made inside a
  transaction; it is bounded by batch size × `KAFKA_PUBLISH_TIMEOUT_MS`.
- A resource gets one event per batch: a burst on one resource goes out one by one.
- Choosing a batch reads every pending row: 93 ms measured with 120 000 pending events on 50 001 resources.
- Receipts and published events are purged after `WEBHOOK_RETENTION_DAYS` (30, never less than 4: longer than the
  retries of Mangopay). `processed_events` is never purged, so a replayed topic stays a duplicate.
- With PostgreSQL `GET /ready` no longer sees Kafka: a long outage shows in `outbox_pending` and
  `outbox_oldest_age_seconds`, which must be alerted on. Until the metrics are exported (wave 2), the signal is the log line
  `outbox not published, next try soon`.
- Metrics: `outbox_pending`, `outbox_oldest_age_seconds`, `outbox_published_total`
  ([KPI catalogue](../quality/kpi-catalogue.md)).

Protected by `tests/support/suites/unit-of-work.suite.ts` (memory and PostgreSQL), `tests/persistence/relay.spec.ts` and
`outbox.spec.ts`, `tests/integration/resilience/event-bus-down.spec.ts` (memory), `tests/e2e-persistence/` (Kafka down then
up in both modes, API killed in the middle of the relay, ledger database down), and the "Kafka down" scenarios of
Postman and Karate.
