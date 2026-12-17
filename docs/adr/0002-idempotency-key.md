# ADR 0002 — Idempotency-Key required on payer creation

Status: accepted (2026-12-17)

**Context.** A payment client retries (network errors, double click). Creating the same payer twice at Mangopay is a real defect.

**Decision.** `POST /users` requires `Idempotency-Key` (16–64 chars). Same key + same body replays the first result (`Idempotent-Replayed: true`); same key + other body = 422. The key is forwarded to Mangopay, identical on every retry. A failed call is not cached.

**Consequences.** Safe retries end to end. The in-memory store has no TTL yet (a real service would use Redis with a TTL); tracked as an improvement.
