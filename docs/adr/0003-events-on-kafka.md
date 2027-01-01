# ADR 0003 — Mangopay webhooks become Kafka events

Status: accepted (2026-12-17). Amended by [ADR 0008](0008-webhook-outbox.md): with `PERSISTENCE=postgres` the webhook stores the event in an outbox, so Kafka down → `200`, and the dedup is in PostgreSQL. With `PERSISTENCE=memory` this ADR still applies: Kafka down → `503`.

**Context.** Mangopay notifies by `GET ?EventType=&RessourceId=&Date=`, needs a 200 within 2 s, retries otherwise, and only sends the resource id.

**Decision.** The webhook only validates, deduplicates (eventId = hash of the three fields) and publishes to `payments.events` with key = resource id (order per payment), then answers. Bus down → 503 so Mangopay retries. `ledger-worker` consumes, validates against the JSON Schema, deduplicates by eventId and sends invalid messages to `payments.events.dlq` with the reason.

**Rejected messages (PQL-48, 2026-12-25).** An operator sends them again with `npm run dlq:replay` ([flow 9](../flows.md#send-them-again)): by hand and never by
itself, because a message is only accepted once its cause is repaired. What was replayed is remembered in the rejected topic itself, as a mark written
behind the message in the same partition: it lives as long as the message, and needs neither a database nor one more topic. A
committed offset was rejected: it says "everything before", and a message left aside, or one chosen alone, would be forgotten. Sent
first, marked after: a crash sends it twice, which the ledger absorbs. A message refused again carries `replays` and is no longer sent by `--all`.

**Consequences.** Fast, at-least-once and ordered per payment; consumers must be idempotent (they are).
