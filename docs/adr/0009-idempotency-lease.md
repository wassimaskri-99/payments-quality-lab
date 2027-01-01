# ADR 0009 — Idempotency keys are reserved with a lease, in the database

Status: accepted (2026-12-18). Completes [ADR 0002](0002-idempotency-key.md).

**Context.** The first store kept promises in the memory of one process: keys were lost at each restart, two
instances could both call Mangopay, and nothing limited its size. A process can also die between the Mangopay call
and the stored response.

**Decision.** Three short steps, the same algorithm for both storages (`LeasedIdempotencyStore`):

1. *Reserve* the key in one atomic statement (`INSERT … ON CONFLICT DO UPDATE … WHERE`): only one caller gets it.
2. *Work* (Mangopay, then the payer) **without holding a database connection**.
3. *Complete*: store the response, only if the reservation is still ours (`locked_until` is the fencing value).

| Situation | Result |
| --- | --- |
| Same key, same body, first call finished | replay (`Idempotent-Replayed: true`) |
| Same key, other body, at any moment | `422 IDEMPOTENCY_KEY_REUSED`, without waiting |
| Same key, same body, first call running | wait up to `IDEMPOTENCY_WAIT_MS`, then `409 IDEMPOTENCY_REQUEST_IN_PROGRESS` + `Retry-After` |
| The work fails | the reservation is deleted, the same key can be sent again |
| The process dies, or the database is lost, during the work | the key is locked until the end of the lease, then the next identical request takes it over |

The lease cannot be configured shorter than the slowest possible provider call (token, call, new token and
same call after a `401`, lookup of the original answer: every retry and the longest wait), otherwise
two calls could run for one key. Rows live 24 h (`IDEMPOTENCY_TTL_HOURS`), then are purged.

After a takeover Mangopay may be called a second time. It receives the same `Idempotency-Key`, so it answers `409` and
we read the user it had created ([ADR 0012](0012-mangopay-idempotency.md)), and `UNIQUE (provider_user_id)` makes `PayerRepository.save` return the payer already stored.

**Alternatives rejected.** A transaction open during the Mangopay call: one pool connection per slow call, the pool is
empty after 10. Advisory locks: they need an open connection too. Redis: one more system to run and back up, while the
database is already there.

**Consequences.** Callers waiting behind a call that fails take over one after the other, not all at once. The clocks
of the instances must agree within a few seconds (the margin of the lease). Protected by
`tests/support/suites/idempotency-store.suite.ts` (memory and PostgreSQL) and `tests/persistence/`.
