# ADR 0002 — Idempotency-Key required on payer creation

Status: accepted (2026-12-17). The key sent to Mangopay: changed by [ADR 0012](0012-mangopay-idempotency.md)

**Context.** A payment client retries (network errors, double click). Creating the same payer twice at Mangopay is a real defect.

**Decision.** `POST /users` requires `Idempotency-Key` (16–64 chars). Same key + same body replays the first result (`Idempotent-Replayed: true`); same key + other body = 422. The key is forwarded to Mangopay, identical on every retry. A failed call is not cached.

**Consequences.** Safe retries end to end. Storage, lease and TTL: [ADR 0009](0009-idempotency-lease.md).
