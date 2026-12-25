# ADR 0012 — Idempotency towards Mangopay: derived key, and the original answer after a 409

Status: accepted (2026-12-24). Replaces the last part of the decision of [ADR 0002](0002-idempotency-key.md) ("the key is
forwarded to Mangopay"). From the official documentation, not yet checked against the sandbox.

**Context.** We assumed that Mangopay answers a repeated `Idempotency-Key` with the same result. It does not: a key seen in
the last 24 hours gets `409`, whatever the first answer was, and the first answer is read at `GET /responses/{key}`
([source](https://docs.mangopay.com/api-reference/overview/idempotency)). So a user created just before a timeout was lost:
our retry got `409`, taken for a refusal (`502 PROVIDER_REJECTED`). Mangopay also takes 16 to 36 letters, digits or dashes
only, while we accept 16 to 64 characters and `_`. And `POST /users/natural` was stopped on 2025-12-15, replaced by
`POST /sca/users/natural`, with no SCA step for a `PAYER`.

**Decision.**

- The public contract does not change. The key sent to Mangopay is a UUID **derived** (SHA-256) from the operation, the
  client's key and the body: the same on every retry, after a restart and on every instance; another one when the body has
  been corrected, or the `409` would give back the answer to the previous body.
- After a `409`, `MangopayClient` reads the original answer once:

| Original answer | Result |
| --- | --- |
| 2xx | its body, as if the call had just succeeded |
| 4xx, except 429 | `PROVIDER_REJECTED` |
| 429, 5xx, unreadable, or key unknown | `PROVIDER_UNAVAILABLE` |

- A 2xx that cannot be used (invalid JSON, body cut, no `Id`) is `PROVIDER_UNAVAILABLE`, never `PROVIDER_REJECTED`:
  Mangopay may have created the resource. "Rejected" tells the client to correct the request, and a corrected request has
  another key, so it could create a second one; "unavailable" tells it to send the same one again. An unreadable body is
  retried at once like a 5xx (same key, so `409`, then the original answer). A 2xx without `Id` is not: it would come back.
- A `401` means the token was refused before any work: one new token, and the same call with the same key. A second `401` is
  `PROVIDER_REJECTED`. The lookup after a `409` does not renew the token: it ends as `PROVIDER_UNAVAILABLE`, and the next
  request with the same key does.
- A token request refused (any 4xx) is `PROVIDER_UNAVAILABLE`, for every operation: the call was not sent, and an earlier try with
  the same key may have done the work. "Rejected" would let the client correct a request that is right, with another key.
- The lease ([ADR 0009](0009-idempotency-lease.md)) covers five calls (token, call, new token, call, lookup), each with
  3 timeouts of 3 s and 2 waits of 2 s (`PROVIDER_RETRY_AFTER_MAX_MS`): 70 s by default. After a crash the key stays locked
  that long.

**Alternatives rejected.** *A new key after a 5xx*: Mangopay may have done the work, so it could create a second user, and
later a second payment. *Forward the client's key when it fits*: two behaviours to test, and a corrected body would still get
the old answer. *Restrict our own key to 36 characters*: breaking change of the contract.

**Consequences.** If Mangopay keeps a 429 or a 5xx under the key, the same request stays `502` for 24 hours: the client
must send it with a new `Idempotency-Key`. The same if it keeps a `401`: the replay would only find the refusal. Both to
check in the sandbox. Protected by
`tests/integration/resilience/provider-idempotency.spec.ts`, `tests/persistence/failures.spec.ts` and Karate `@resilience`.
