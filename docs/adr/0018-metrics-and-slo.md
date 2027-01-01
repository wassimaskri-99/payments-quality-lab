# ADR 0018 — Metrics on an internal port, one set of alert rules, a dead webhook seen by what it no longer tells

Status: accepted (2027-01-01). Decided by the owner: the dependency `prom-client`.

**Context.** The catalogue of metrics existed since wave 0, its implementation did nothing. Nobody was told of a problem unless an admin
opened the dashboard. And one failure was invisible: after 100 failed notifications in a row for one event type, Mangopay makes the hook
`INVALID` and sends nothing more ([source](https://docs.mangopay.com/webhooks)). The reconciliation ([ADR 0013](0013-payin-reconciliation.md))
then repairs every pay-in, 20 to 25 minutes late, and hides the cause.

**Decision.**

- **`prom-client` 15.1.3 behind the port `Metrics`**, in `infrastructure/` only. The names, labels and label values are one constant per service: the
  types, the adapter and the test of the catalogue all come from it. No default metric of Node: the catalogue is closed.
- **Counted where it is stored.** `MeteredUnitOfWork` wraps the unit of work: pay-ins, refunds and duplicate notifications are counted once
  the transaction is committed, whoever wrote them. No use case knows about it. Requests are measured on their connection
  (`request-metrics.ts`), because Fastify calls no hook when the caller leaves first (`status_class="aborted"`): Mangopay leaves after 2 s. Calls to Mangopay by `MangopayClient`, one for each attempt.
- **`GET /metrics` on `METRICS_PORT`**, its own listener. Off by default. The API refuses to start when it is the public port or is taken. Why not a
  route of the API: the numbers tell the volume of payments, the failures of Mangopay and the moment when the service is weak. A
  route is one forgotten `access` or one proxy rule from the internet; a port that is not published is not. docker compose passes
  the variable and publishes nothing. Same for the worker: `:3100` is published by docker compose.
- **One set of alert rules.** Every minute, `WatchDashboard` reads the dashboard like an admin, and puts its alerts in `dashboard_alerts` and the gap in
  `reconciliation_gap`. Only with `METRICS_PORT`. Prometheus and the admin space cannot disagree. One
  rule is for Prometheus only, because it needs several readings: `LedgerGapLasting`, a gap that never comes back to 0 in 30 minutes. One reading
  cannot tell a lost credit from an event on its way, and `LEDGER_GAP` stays silent about it while payments follow each other. `dashboard_read_timestamp_seconds` tells when
  this reading has stopped.
- **`NOTIFICATIONS_MISSING`**: the last 3 pay-ins that succeeded, or the last 3 that failed, got their result without a notification, in 3 days at
  most. A pay-in that has ended and has no receipt of its result was settled by our own reading. Each result apart, because Mangopay has
  one hook for each event type. One notified pay-in of ours ends the alert. A notification for an id that is not ours changes nothing: anybody can send one.
- **`WebhookFailing`** comes before it: we answer errors, or later than the 2 s that Mangopay accepts, or it has already left, or our own limit refuses it
  ([ADR 0016](0016-rate-limits-and-headers.md)). `CallersRefused` tells the refusals of each limit. That is the time left before the hook is cut.
- **SLO and burn rate**: [slo.md](../quality/slo.md), `infra/monitoring/alerts.yml`, one sheet per alert in [docs/runbooks](../runbooks/README.md).

**Alternatives rejected.** *Age of the last notification while pay-ins wait*: the reconciliation leaves a pay-in waiting for 5 minutes at most, so
the alert would blink; with little traffic, an old notification is normal. *`GET /hooks` at Mangopay*: the exact answer, but one more call, one more right, and
not testable without the sandbox; to add if the alert proves too slow. *A share of reconciled pay-ins*: one lost notification among two is 50 %.
*Counters in each use case*: eight places to forget, and a count before the commit. *`/metrics` with a password*: one more secret to rotate. *Alert
rules on raw counters for what the dashboard already knows*: two definitions of the same problem.

**Consequences.**

- With `METRICS_PORT`, the sums of the dashboard are read every minute by each instance. They read every pay-in: to watch when the table grows
  (`DashboardNotRead` is raised when it takes longer than `DB_QUERY_TIMEOUT_MS`).
- Refund hooks are not watched by `NOTIFICATIONS_MISSING`: the result of a refund normally comes with the answer, without any notification.
- Under 3 pay-ins of one result in 3 days, a dead hook is not seen. Mangopay can send an e-mail itself: the sheet says to set it.
- The alert is a new value of `Dashboard.alerts`: a front-end older than the API has no text for it. Deploy the front-end first, or together.
- npm marks `prom-client` as deprecated: the project moves to `@prometheus-io/client`. Two files import it, one per service. To decide by the owner.
- OpenTelemetry later: with two services and `X-Request-Id` in every log and event, a trace adds little today; it needs a collector to send to.

Protected by: `tests/unit/kpi-catalogue.spec.ts` (catalogue = code, values included), `tests/unit/payments-api/metrics.spec.ts`,
`tests/architecture/monitoring.spec.ts` (rules, buckets, sheets), `tests/persistence/runbooks.spec.ts` (their queries run), and the suite of the
dashboard figures shared by memory and PostgreSQL.
