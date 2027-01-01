# ADR 0013 — Pay-ins left without a result are read again at Mangopay

Status: accepted (2026-12-25), implemented on `feature/PQL-11-reconciliation`. Replaces the first "limite connue" of
[ADR 0006](0006-card-web-payin.md).

**Context.** The status of a pay-in only changes when a notification arrives, and Mangopay stops after 3 days
([ADR 0008](0008-webhook-outbox.md)). Two gaps:

1. **Lost notifications.** The pay-in stays `CREATED` for ever. If the payer has paid, the ledger misses the credit, and the
   front-end keeps sending the payer back to a finished payment page.
2. **API stopped between the answer of Mangopay and the insert.** ADR 0006 says that a credit can be missed. Reading the code,
   the gap is smaller: `redirectUrl` leaves the API only after the insert (`CreatePayin.start`), so nobody has seen the
   payment page and nobody can have paid. Only a failure can be notified. If the client then retries with its key, the
   pay-in is inserted *after* its failure was accepted as unknown: this is gap 1 again. The same happens without a stop, when
   Mangopay creates the pay-in but answers too late: the client gets `504` and sends its key again.

A paid pay-in is unknown to us only if its row was lost **after** the insert: restart with `PERSISTENCE=memory` (what
`config/env/` used until 2027-01-01) or restore of an old backup. No periodic read of our own table can find those.

**Decision.**

- A background task reads at Mangopay each pay-in still `CREATED` after 20 minutes (the payment session lasts 15,
  [seed.md](../data/seed.md)), every 5 minutes, one at a time, for 7 days. Same port as the webhook: `readPayinOutcome`,
  but one attempt only: the next pass is the retry. 100 reads per pass at most. A pass starts where the previous one ended,
  or the oldest pay-ins, for example those that Mangopay refuses to tell, would keep the others from being read.
- **At once** when a pay-in has just been stored and a result was already notified for it (a receipt of its resource exists):
  one read, after the idempotency key is completed. It only shortens the wait: when it fails, the creation succeeds all the same
  (`201`, status `CREATED` as in the contract), a warning is logged and the task above does the work. The receipt alone proves
  nothing: anybody can call the webhook. Nothing is read when the pay-in found in the store has already ended: a first request
  stored it and was killed, its result was notified, then the client sent its key again (PQL-47).
- When Mangopay gives a result: status, history and event in **one unit of work**, outside the HTTP call. The event is
  written only if `changeStatus` returned `true`: two instances, or a notification at the same moment, give one change.
- The event has the shape of today (`PAYIN_NORMAL_SUCCEEDED|FAILED`, `source: mangopay-webhook`, `occurredAt` = time of the
  read). Its `eventId` comes from the type and the resource only, never from a date: an event **without** `payin` may have left
  for the same result, and with the same `eventId` the ledger would take ours for a duplicate and never credit.
  The worker validates `source` against a closed list: a new value would go to the DLQ of a worker not yet updated.
- Mangopay fails for one pay-in: logged with our id, the next one is read. Three failures in a row end the pass, whatever fails
  (Mangopay, the database, Kafka with `memory`), except a `REJECTED` about this pay-in only: Mangopay does answer. A `401` or a
  `403` is not one of those: our key or our rights are refused, so the next ones would be too, and it counts (PQL-47; before,
  120 late pay-ins gave 200 reads and 100 warnings per pass). The next pass goes on after them: one pay-in that alone gets a
  `403` stops nobody, and three in a row only delay the others by one pass. A pay-in that Mangopay
  does not know (`404`) is logged once per process, not at every pass, and still counted and read. Pay-ins older than 7 days are
  counted in one warning per pass, never closed by us.
- A success notified for an unknown pay-in keeps its `200` and its event without `payin`, and is now **logged as a warning**
  with its resource id: before, this loss left no trace in the logs.

**Alternatives rejected.** *Store an intent before calling Mangopay*: a nullable `provider_payin_id` and a new status, for a
window in which no money can move. *Refuse (`503`) a notification of an unknown pay-in*: Mangopay would send for 3 days
those that are not ours. *Rebuild the row from `GET /payins/{id}`* (author, amount and addresses are there): only useful after
a restore; to decide with [ADR 0011](0011-production-backups.md). *Read Mangopay again inside `GET /payins/{id}`*: a payer
who has closed the page is never settled, and a read would write.

**Consequences.** Two indexes and one variable more, no change of contract. Every API instance runs the task: the changes are
safe, the reads at Mangopay are multiplied by the number of instances. On SIGTERM the pay-in being settled is finished, the
next one is not read. A notification received in the few milliseconds of the insert can still be missed by the read "at once":
the task finds it. A late notification after a reconciliation has another `eventId`: stored, not credited twice
(`uq_ledger_entries_payin_credit`), counted as `already_credited`. That outcome is therefore normal and no longer raises an
alert. This concerns the same result only: a notification of the **other** result, for a pay-in already ended, changes nothing,
publishes nothing and is answered `duplicate`, as for a refund ([ADR 0015](0015-refunds.md)); its event said something that
Mangopay had not confirmed, and could not move money (PQL-47). A success announced for a pay-in stored as `FAILED` is logged as a
warning with our id: a payer may have paid. A real difference between pay-ins and ledger is what
`reconciliation_gap` measures (KPI catalogue). With `memory` the task works until the next restart only. A forged notification can write a warning.

**To check in the official doc.** The payer gets the payment page by `RedirectURL` only. A page never opened ends as `FAILED`
(otherwise it ends in the 7-day warning). The `Date` of a notification is the `ExecutionDate` of the pay-in: then
`occurredAt` should use it. Limits on the number of calls.

## Where it is

- `application/use-cases/settle-payin.ts` (one pay-in), `reconcile-payins.ts` (one pass), `catch-up-payin.ts` (at once);
  `infrastructure/pass-loop.ts`, `main/background.ts`; migration `1766707200000_index-payins-to-reconcile.sql`.
- Tests: `tests/unit/payments-api/reconcile-payins.spec.ts`, `reconciliation-refused.spec.ts`, `card-payin.spec.ts`, `pass-loop.spec.ts`;
  `tests/support/suites/unit-of-work.suite.ts` (memory and PostgreSQL); `tests/integration/resilience/card-payin.spec.ts`;
  `tests/persistence/payin-reconciliation.spec.ts` (two instances, SIGTERM, API killed).
