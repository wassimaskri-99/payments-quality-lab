# ADR 0015 — Refunds: recorded before Mangopay is asked, replayed with one key, debited once

Status: accepted (2026-12-25). Decided by the owner: refunds from the admin space.

**Context.** Mangopay refunds a `SUCCEEDED` pay-in with `POST /v2.01/{ClientId}/payins/{PayInId}/refunds`: `AuthorId`,
optional `DebitedFunds` (then `Fees` is required), answer with `Id` and `Status` `CREATED | SUCCEEDED | FAILED`
([source](https://docs.mangopay.com/api-reference/refunds/create-refund-payin)). A pay-in moves no money until the payer has
seen a page; a refund moves money **as soon as it is asked**. So a crash or a lost answer must never lead to a second one.

**Decision.**

- **Who, how much.** Admins only. Full or partial: the amount is always explicit, in the currency of the pay-in, and the
  front-end proposes what is left. Several refunds are allowed until the pay-in is used up. Our fees are 0, so we send `DebitedFunds`
  and `Fees: 0`.
- **Three steps** (`refunds`: `ref_` id, pay-in, amount, status, `provider_refund_id`, `request_key` unique, `requested_by`, request id):
  1. One transaction: lock the row of the pay-in (`FOR UPDATE`), check `SUCCEEDED` and *already refunded or running + amount ≤
     pay-in*, insert the refund `CREATED`. Two simultaneous refunds cannot exceed the pay-in: the second one waits, then
     counts the first. `409 PAYIN_NOT_REFUNDABLE`, `422 REFUND_EXCEEDS_PAYIN`.
  2. Ask Mangopay, without a database connection. Key of [ADR 0012](0012-mangopay-idempotency.md), derived from **our refund id**: the same
     for every try.
  3. One transaction: Mangopay's id, status and event, only if the refund is still `CREATED`.
- **Outcome of step 2.** `REJECTED`: refund `FAILED`, its amount is free again, except for `401`, `403` and `408`: they are given before
  Mangopay looks at the key, so they say nothing of an earlier try and count as `UNAVAILABLE`. `TIMEOUT` or `UNAVAILABLE`: nobody knows, the refund
  stays `CREATED` and keeps its amount. A token request refused, whatever its status, and an original answer that cannot be read are
  `UNAVAILABLE` too ([ADR 0012](0012-mangopay-idempotency.md)): the refund itself was not refused. The answer is `201`
  with the refund in all three cases: it exists, its status tells the rest.
- **Our own `Idempotency-Key`** is `request_key`, in the same transaction as the refund: no lease. Same key and content: the refund
  as it is now (`Idempotent-Replayed: true`), Mangopay is not asked. Other content: `422`. Kept as long as the refund.
- **Result later.** `PAYIN_REFUND_SUCCEEDED | FAILED` only says "look": the refund is read again at Mangopay (id, pay-in, amount and
  currency checked) before anything changes, as in [ADR 0006](0006-card-web-payin.md).
- **Result of an id we do not know** (PQL-46). The answer that carried this id was lost; after 23 hours nobody asks again, so the
  notification is the last chance. Mangopay is read, outside any transaction, and only its answer counts: pay-in, amount, result, `Tag`.
  - **`Tag`** is `payments-quality-lab ref_…`: Mangopay keeps it and gives it back, so it says which refund of ours this is, even
    among several of the same amount. The key towards Mangopay is still made from the body with the old `Tag`
    (`payments-quality-lab`): otherwise a refund asked before this change and asked again after it would get a second key, and be made twice.
  - The refund is ours when it is `CREATED`, without an id, of this pay-in, amount and currency, **and** the `Tag` names it, or is the old
    one and no other refund fits. Then id, result, receipt and event are stored in one transaction, under the lock of the pay-in.
    The event has the id of a result read by us, never that of the notification: it may have left before, without the refund.
  - It may be ours but nothing proves which one (old `Tag` and several fit; no `Tag` of ours, so maybe made in Mangopay itself; the named one
    has another amount or has ended; old `Tag`, and only refused ones fit): nothing is guessed, no refund changes, one `error` line gives the ids
    to compare. `REFUNDS_WITHOUT_RESULT` stays on for those still `CREATED`; when ours is held as `FAILED`, that line is the only trace.
  - A success announced for a refund stored as `FAILED` with its id: `duplicate`, and a warning, as for a pay-in ([ADR 0013](0013-payin-reconciliation.md)).
  - None fits: an event without a refund and, for a success, a warning, as before. Not confirmed, unknown to Mangopay (`404`) or
    Mangopay down: `502` or `504`, nothing stored, so it is notified again.
  - **Abuse.** Anybody can call the webhook, and each call with an unknown id now costs one read at Mangopay: one attempt, no
    transaction open, nothing stored unless Mangopay confirms. No limit of our own: `POST /users` already costs a creation to a
    caller without a session, and a notification about a running pay-in up to three reads. A limit per IP belongs to the proxy ([ADR
    0014](0014-accounts-sessions-authorisation.md)).
- **Reconciliation**, in the pass of [ADR 0013](0013-payin-reconciliation.md), for refunds `CREATED` for 5 minutes (a request lasts
  77 s at most): with Mangopay's id, read it, for 7 days; without it, send step 2 again with the same key, **only during the first 23 hours**.
  Mangopay forgets a key after 24 hours: later, the same request would be a second refund. Then nobody asks again, the amount stays
  reserved, and the dashboard says `REFUNDS_WITHOUT_RESULT`: a person looks in Mangopay's own dashboard.
- **Event and ledger.** `PAYIN_REFUND_*` with the blocks `payin` and `refund`. The worker writes one `debit` of the amount of the refund when
  the type and `refund.status` both say succeeded; new column `refund_id`, unique for a debit. The key of the message is the refund, so a
  debit can arrive before the credit of its pay-in: a sum does not mind. One event for each result: a notification of a result that we
  have already read adds none, and is answered `duplicate`. No event for a refund that never got an id at Mangopay.
- **Pay-in.** Its status stays `SUCCEEDED` (final) and `updatedAt` does not move: it is the date of the receipt. `refundedAmount`
  (sum of the `SUCCEEDED` refunds) is added to it when there is one.
- **Audit.** The row is the audit: who (`requested_by`), what, when, `X-Request-Id`; it is never deleted, its amount never updated (rights
  of the role). The log line holds our ids only.
- **Dashboard and ledger.** The API never reads the database of the ledger. `ledger-view` gets `GET /totals` (credits and debits per
  currency), read over HTTP (`LEDGER_URL`, 2 s, one try). Not set or down: the dashboard answers all the same, with `LEDGER_UNAVAILABLE`.
  `LEDGER_GAP`: a gap that what was settled in the last 5 minutes cannot explain (above the pay-ins, or below minus the refunds), so
  steady traffic hides a permanent gap only while it is smaller than that; it is told at the first quiet moment. Exact would need the
  dates of our results in `GET /totals`. The `gap` of each currency is always shown.

**Alternatives rejected.** *Ask first, store after*, as for pay-ins: a crash would leave a refund nobody knows. *Client key towards
Mangopay*: two admins, two keys, two refunds, and nothing to replay after a restart. *Status `REFUNDED` on the pay-in*: breaks "final",
and says nothing of a partial one. *Totals of the ledger by events back to the API*: a second flow for four numbers.

**Consequences.** Two tables written, one lock on one pay-in. The worker must be deployed **before** the API that sends `refund`: an
older worker refuses the unknown block (DLQ). A stuck refund needs a person, on purpose. When Mangopay did make it, its
notification still records it, whenever it comes (see above); a refund that Mangopay never made cannot be closed: its amount
stays reserved and the alert stays on.
All this holds with `PERSISTENCE=postgres` only. With `memory` (every file of `config/env/` until 2027-01-01), a restart forgets the pay-ins and
the refunds, one without an answer included, and the ledger, which does not forget at the same moment, then shows a gap. No refund of a refund, no dispute.

**To check in the official doc.** `Fees` of 0
accepted. That `GET /refunds/{RefundId}` gives the `Tag` back like the creation does (without it: the alert, never a guess). Which wallet must have the money, and the `ResultCode` when it has not. Whether a `5xx` is kept under the key. Whether a known key gets its `409`, also when the body has another `Tag` than the first time (a refund asked before the deployment of PQL-46 and again after it),
before the content is checked: if not, asking again for a refund already made could get a `400`, taken for a refusal.

Protected by: the refund suite shared by memory and PostgreSQL (20 simultaneous refunds, sum never above), a kill between
steps 1 and 3 with one refund counted at the mock, the clock at 22 h 59 and 23 h 01, one debit for three notifications;
`tests/persistence/late-refund.spec.ts` for the ids we do not know.

**Checked in the official doc.** [`GET /refunds/{RefundId}`](https://docs.mangopay.com/api-reference/refunds/view-refund) and the events
`PAYIN_REFUND_CREATED | SUCCEEDED | FAILED` ([list](https://docs.mangopay.com/webhooks/event-types)).

**Decided by the owner (2026-12-25).** No refund on a deployed environment before PostgreSQL: `REFUNDS_ENABLED=0` in
`config/env/*.env` answers `403 FORBIDDEN`. In memory, a restart forgets a refund and the amount it reserves, so it could be made
twice. A test refuses `REFUNDS_ENABLED=1` with `PERSISTENCE=memory` in these files. Since 2027-01-01 they use PostgreSQL: open on `test`, still closed on `preprod` and `prod`, which can reach the sandbox (checks above).
