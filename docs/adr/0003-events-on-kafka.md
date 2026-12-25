# ADR 0003 — Mangopay webhooks become Kafka events

Status: accepted (2026-12-17). Amended by [ADR 0008](0008-webhook-outbox.md): with `PERSISTENCE=postgres` the webhook stores the event in an outbox, so Kafka down → `200`, and the dedup is in PostgreSQL. With `PERSISTENCE=memory` this ADR still applies: Kafka down → `503`.

**Context.** Mangopay notifies by `GET ?EventType=&RessourceId=&Date=`, needs a 200 within 2 s, retries otherwise, and only sends the resource id.

**Decision.** The webhook only validates, deduplicates (eventId = hash of the three fields) and publishes to `payments.events` with key = resource id (order per payment), then answers. Bus down → 503 so Mangopay retries. `ledger-worker` consumes, validates against the JSON Schema, deduplicates by eventId and sends invalid messages to `payments.events.dlq` with the reason.

**Consequences.** Fast, at-least-once and ordered per payment; consumers must be idempotent (they are).
