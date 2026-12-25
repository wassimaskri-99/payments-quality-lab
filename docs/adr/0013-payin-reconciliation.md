# ADR 0013 — Pay-ins left without a result are read again at Mangopay

Status: proposed (2026-12-25). Would replace the first "limite connue" of [ADR 0006](0006-card-web-payin.md).

**Context.** The status of a pay-in only changes when a notification arrives, and Mangopay stops after 3 days
([ADR 0008](0008-webhook-outbox.md)). Two gaps:

1. **Lost notifications.** The pay-in stays `CREATED` for ever. If the payer has paid, the ledger misses the credit, and the
   front-end keeps sending the payer back to a finished payment page.
2. **API stopped between the answer of Mangopay and the insert.** ADR 0006 says that a credit can be missed. Reading the code,
   the gap is smaller: `redirectUrl` leaves the API only after the insert (`CreatePayin.start`), so nobody has seen the
   payment page and nobody can have paid. Only a failure can be notified. If the client then retries with its key, the
   pay-in is inserted *after* its failure was accepted as unknown: this is gap 1 again.

A paid pay-in is unknown to us only if its row was lost **after** the insert: restart with `PERSISTENCE=memory` (what
`config/env/` uses today) or restore of an old backup. No periodic read of our own table can find those.

**Decision.**

- A background task reads at Mangopay each pay-in still `CREATED` after 20 minutes (the payment session lasts 15,
  [seed.md](../data/seed.md)), every 5 minutes, one at a time, for 7 days. Same port as the webhook: `readPayinOutcome`.
- When Mangopay gives a result: status, history and event in **one unit of work**, outside the HTTP call. The event is
  written only if `changeStatus` returned `true`: two instances, or a notification at the same moment, give one change.
- The event has the shape of today (`PAYIN_NORMAL_SUCCEEDED|FAILED`, `source: mangopay-webhook`, `occurredAt` = time of the
  read). The worker validates `source` against a closed list: a new value would go to the DLQ of a worker not yet updated.
- Mangopay fails for one pay-in: logged with our id, the next one is read. Three `TIMEOUT` or `UNAVAILABLE` in a row end the
  pass. Pay-ins older than 7 days are counted in one warning per pass, never closed by us.
- A success notified for an unknown pay-in keeps its `200` and its event without `payin`, and is now **logged as a warning**
  with its resource id: today this loss leaves no trace in the logs.

**Alternatives rejected.** *Store an intent before calling Mangopay*: a nullable `provider_payin_id` and a new status, for a
window in which no money can move. *Refuse (`503`) a notification of an unknown pay-in*: Mangopay would send for 3 days
those that are not ours. *Rebuild the row from `GET /payins/{id}`* (author, amount and addresses are there): only useful after
a restore; to decide with [ADR 0011](0011-production-backups.md). *Read Mangopay again inside `GET /payins/{id}`*: a payer
who has closed the page is never settled, and a read would write.

**Consequences.** One index and one variable more, no change of contract. A late notification after a reconciliation has
another `eventId`: stored, not credited twice (`uq_ledger_entries_payin_credit`), but it raises the `already_credited` alert of
the KPI catalogue. With `memory` the task works until the next restart only. A forged notification can write a warning.

**To check in the official doc.** The payer gets the payment page by `RedirectURL` only. A page never opened ends as `FAILED`
(otherwise it ends in the 7-day warning). The `Date` of a notification is the `ExecutionDate` of the pay-in: then the task
should use it, and the late notification becomes a plain duplicate. Limits on the number of calls.

## Implementation steps

1. `application/use-cases/settle-payin.ts`: move `settled()` out of `receive-provider-notification.ts`, and refuse to publish a
   result while the stored status is still `CREATED`. Test: `card-payin.spec.ts`.
2. Port `PayinRepository`: `findUnsettled` (a window of creation dates, pages ordered by `(created_at, id)`) and the count of
   the older ones; memory and PostgreSQL; migration with a partial index on `payins (created_at, id) WHERE status = 'CREATED'`; `schema.md`.
   Test: `unit-of-work.suite.ts` (both storages), `schema-drift.spec.ts`.
3. `application/use-cases/reconcile-payins.ts`, `execute()` = one pass, returns what it settled and what failed. Unit tests:
   19 and 21 minutes, 7 days, still `CREATED`, failure of one, three failures, notification at the same moment.
4. `main/background.ts`: loop without overlap; the pay-in being settled is finished before the connections close.
   `PAYIN_RECONCILE_INTERVAL_MS` (300 000) in `config.ts` and the README. Test: `config.spec.ts`.
5. Warning for an unknown success: a callback from `main/`, as for storage problems. Test: `receive-notification.spec.ts`.
6. `tests/persistence/payin-reconciliation.spec.ts`: no notification → status, history, one outbox event; API killed after the
   answer of Mangopay, failure notified, then retry with the same key → `FAILED`. Correct ADR 0006 and `architecture.md`.
