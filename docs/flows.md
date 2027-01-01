# Flows

What happens from a click, a notification or a timer until the money is in the ledger, and who repairs what when something
stops on the way. Layers and rules: [architecture.md](architecture.md). Why it is so: the [ADR](adr/).

## Map

| Flow | Starts with | Ends with |
| --- | --- | --- |
| [1. Sign-up, sign-in, session](#1-sign-up-sign-in-session) | a person, in the front | a row in `accounts`, then a row in `sessions` and its cookie |
| [2. Card pay-in](#2-card-pay-in) | a payer, "Pay" | the payer back from Mangopay, on a page that waits for the result |
| [3. Result of a pay-in](#3-result-of-a-pay-in) | a notification of Mangopay | pay-in `SUCCEEDED` or `FAILED`, and its event in the outbox |
| [4. Outbox, Kafka, ledger](#4-outbox-kafka-ledger) | a row in `outbox` | a credit or a debit in `ledger_entries`, or nothing to move |
| [5. Reconciliation of pay-ins](#5-reconciliation-of-pay-ins) | a pay-in just stored, or a timer of 5 minutes | the same as flow 3, without a notification |
| [6. Refund](#6-refund) | an admin | refund `SUCCEEDED` or `FAILED`, and its event in the outbox |
| [7. Refund without an answer](#7-refund-without-an-answer) | a notification, or a timer of 5 minutes | the same as flow 6 |
| [8. Dashboard](#8-dashboard) | an admin | figures, comparison with the ledger, alerts |
| [9. Rejected messages](#9-rejected-messages) | a message the ledger cannot accept | the topic `payments.events.dlq` |

```mermaid
flowchart LR
  payer((Payer)) --> payin[2. Card pay-in]
  payin --> result[3. Result of a pay-in]
  payin -. no notification .-> late[5. Reconciliation]
  admin((Admin)) --> refund[6. Refund]
  refund -. no answer .-> lost[7. Refund without an answer]
  result --> outbox[(outbox)]
  late --> outbox
  refund --> outbox
  lost --> outbox
  outbox --> ledger[4. Kafka and ledger]
  ledger -. refused .-> dlq[9. Rejected messages]
  ledger --> dashboard[8. Dashboard]
```

Not flows of their own: the lists and `GET` routes only read; `POST /users` (deprecated) is flow 1 without the account; the
admins of `ADMIN_ACCOUNTS` are stored at start-up (`SyncAdmins`); expired keys, sessions, attempts, receipts and published
events are purged every hour.

### How to read the tables

- Everything is described with `PERSISTENCE=postgres`. What changes with `memory` is said when it matters: no outbox, and a
  restart forgets everything.
- "Again" = who does the step again. Without a name in this column, nobody does: see [What nobody repairs](#what-nobody-repairs).
- Tests are named from `tests/`; `front/` ones run with `npm run test:front`, `persistence/` ones on a real PostgreSQL,
  `e2e*/` ones with a broker.

### The same everywhere: a call to Mangopay

One client for all (`MangopayClient`, `callWithRetry`): 3 attempts of 3 s, one attempt only for the reconciliation and for a refund we do not know.

| Mangopay answers | We do | Code told | Proved by |
| --- | --- | --- | --- |
| nothing in 3 s | next attempt | `504 PROVIDER_TIMEOUT` | `integration/resilience/provider-faults.spec.ts` |
| 5xx, connection cut, unreadable 200 | next attempt, after 100 ms then 200 ms | `502 PROVIDER_UNAVAILABLE` | `integration/resilience/provider-faults.spec.ts` |
| 429 | next attempt, after its `Retry-After` (2 s at most) | `502 PROVIDER_UNAVAILABLE` | `integration/resilience/provider-faults.spec.ts` |
| 401 | one new token, same call, same key | `502 PROVIDER_REJECTED` if refused again | `unit/payments-api/mangopay-client.spec.ts` |
| the token request refused | nothing: the call was not sent | `502 PROVIDER_UNAVAILABLE` | `unit/payments-api/mangopay-client.spec.ts` |
| 409, key already seen | read the first answer (`GET /responses/{key}`) | that of the first answer | `integration/resilience/provider-idempotency.spec.ts` |
| any other 4xx | stop | `502 PROVIDER_REJECTED` | `integration/resilience/provider-faults.spec.ts` |

A creation sends a key derived from the operation, the caller's key and the body ([ADR
0012](adr/0012-mangopay-idempotency.md)): asked twice, done once.

### The same everywhere: too many calls

Each instance limits what one person, or one address without a session, can ask: 30 creations, 20 passwords and 600 notifications a
minute ([ADR 0016](adr/0016-rate-limits-and-headers.md)). Above, `429 TOO_MANY_ATTEMPTS` with `Retry-After`: nothing was done, and the key was not
looked at. Again: the person, with the same key; Mangopay for a notification. Proved by `unit/payments-api/rate-limits.spec.ts`.

## 1. Sign-up, sign-in, session

**Trigger.** The forms of `apps/checkout-web`. After a sign-up, the front signs in by itself.

```mermaid
sequenceDiagram
  actor P as Person
  participant F as Front
  participant A as payments-api
  participant M as Mangopay
  participant D as PostgreSQL
  P->>F: name, e-mail, password
  F->>A: POST /accounts, Idempotency-Key
  A->>D: reserve the key (lease 70 s)
  A->>D: e-mail free?
  A->>M: create the payer
  M-->>A: user id
  A->>D: payer + account, one transaction
  A->>D: complete the key
  A-->>F: 201 payer
```

```mermaid
sequenceDiagram
  participant F as Front
  participant A as payments-api
  participant D as PostgreSQL
  F->>A: POST /session
  A->>D: account of this e-mail
  A->>D: count the attempt (10 in 15 minutes)
  A->>A: compare with scrypt
  A->>D: open the session (hash of the token)
  A->>D: forget the attempts
  A-->>F: 200, cookie session
  F->>A: any request, with the cookie
  A->>D: session not over, account not disabled?
  F->>A: DELETE /session
  A->>D: delete the session
```

**States.** The key of a creation: free, `in_progress`, `completed`, then free again after 24 h. A session: open, then closed
by the sign-out, by its end (8 h, never prolonged), because its admin was removed, or because its user changed the password
from another session (`ChangePassword`, `PUT /account/password`).

**Stored.** `idempotency_keys`; `payers` and `accounts` together; `login_attempts`; `sessions`. Never the password nor the token.

**Safe to repeat.** The key with its lease ([ADR 0009](adr/0009-idempotency-lease.md)), `uq_accounts_email`,
`uq_payers_provider_user_id`. Two sign-ins are two sessions. Another password: the hash changes only if it is still the one that was
compared, and the other sessions close in the same transaction.

| What fails | What the person sees | What is left | Again | Proved by |
| --- | --- | --- | --- | --- |
| Mangopay | `502` or `504` | nothing, the key is free | the person, same key | `unit/payments-api/create-account.spec.ts`, `front/account.spec.ts` |
| PostgreSQL, before Mangopay | `503 STORAGE_UNAVAILABLE` | nothing | the person | `persistence/outage.spec.ts` |
| PostgreSQL, after Mangopay | `503`, then `409` until the lease is over | a user at Mangopay | the person, same key: same user | `persistence/outage.spec.ts`, `persistence/restart.spec.ts` |
| Process killed during the call to Mangopay | no answer, then `409` until the lease is over | the same | the same | `persistence/restart.spec.ts` |
| Process killed, account stored, key not completed | `409 EMAIL_ALREADY_USED` | the account, complete | the person signs in | `unit/payments-api/create-account.spec.ts` |
| PostgreSQL, at sign-in or sign-out | `503`; after a sign-out, still signed in | the session, if it was open | the person | `unit/payments-api/sign-in.spec.ts`, `front/session.spec.ts` |
| PostgreSQL, or no answer, while the password changes | an error | the old password with every session, or the new one with this session only | the person: one of the two passwords is right | `support/suites/session-storage.suite.ts`, `front/profile.spec.ts` |
| Two sign-ups at once, one e-mail | `201` and `409` | one account; a user nobody uses at Mangopay | no need | `persistence/accounts.spec.ts` |
| Kafka | nothing: not used here | | | |

## 2. Card pay-in

**Trigger.** `POST /payins` by the payer (`CreatePayin`). An admin cannot pay.

```mermaid
sequenceDiagram
  actor P as Payer
  participant F as Front
  participant A as payments-api
  participant M as Mangopay
  participant D as PostgreSQL
  P->>F: amount
  F->>A: POST /payins, Idempotency-Key
  A->>D: reserve the key
  A->>M: create the Card Web pay-in
  M-->>A: id, RedirectURL
  A->>D: pay-in CREATED + history, then complete the key
  A-->>F: 201, redirectUrl
  F->>M: the payer leaves for the page of Mangopay (card, 3DS)
  M-->>F: back to returnUrl, whatever the result
  loop 10 times, every 2 s
    F->>A: GET /payins/{id}
    A-->>F: status
  end
```

The return address proves nothing: the front only shows the status read in the API (`FollowPayment`). After 20 s it stops, tells
the payer not to pay again, and leaves a button.

### States of a pay-in

```mermaid
stateDiagram-v2
  [*] --> CREATED: stored, flow 2
  CREATED --> SUCCEEDED: Mangopay says so, flow 3 or 5
  CREATED --> FAILED: Mangopay says so, flow 3 or 5
  SUCCEEDED --> [*]
  FAILED --> [*]
```

A result is final. A refund does not change the status of its pay-in.

**Stored.** `payins` and the first line of `payin_status_history` in one statement. No card data anywhere.

**Safe to repeat.** The key with its lease; `uq_payins_provider_payin_id`: stored again, it is the same pay-in. The front
keeps one key per payer and amount in the tab, until the result has been shown (`StartPayment`): double click, "back" and
lost answer give one payment.

| What fails | What the payer sees | What is left | Again | Proved by |
| --- | --- | --- | --- | --- |
| Mangopay refuses or is down | `502` or `504` | nothing here, the key is free | the payer | `integration/resilience/card-payin.spec.ts`, `front/payment.spec.ts` |
| Mangopay creates it but answers too late | normal answer: the retry finds it (`409`) | one pay-in | the client of Mangopay | `integration/resilience/card-payin.spec.ts` |
| PostgreSQL, or process killed, after Mangopay | an error | a pay-in at Mangopay that nobody can pay: its page was given to nobody | the client, same key: same pay-in | `unit/payments-api/card-payin.spec.ts` |
| Process killed, pay-in stored, key not completed | an error, then `409` until the lease is over | the pay-in | the client, same key: same pay-in, with its result if it was notified since; Mangopay is not read again then | `unit/payments-api/card-payin.spec.ts` |
| Restart while the payer is at Mangopay | nothing | the pay-in | no need | `persistence/restart.spec.ts` |
| The session ends meanwhile | signs in, comes back to the same payment | the pay-in | the payer | `front/session.spec.ts` |
| The result does not come in 20 s | "being confirmed", do not pay again | `CREATED` | flow 3 or 5 | `front/payment.spec.ts` |
| Kafka | nothing: not used here | | | |

## 3. Result of a pay-in

**Trigger.** `GET /hooks/mangopay` with an `EventType`, an id and a date (`ReceiveProviderNotification`). Anybody can call
it, so it only says "look": the result comes from Mangopay itself ([ADR 0006](adr/0006-card-web-payin.md)).

```mermaid
sequenceDiagram
  participant M as Mangopay
  participant A as payments-api
  participant D as PostgreSQL
  M->>A: PAYIN_NORMAL_SUCCEEDED, id, date
  A->>D: pay-in of this id, still CREATED?
  A->>M: GET /payins/{id}
  M-->>A: status, id, amount
  alt same result, same id, same amount
    A->>D: receipt + status + history + event, one transaction
    A-->>M: 200 published
  else anything else
    A-->>M: 502, nothing stored
  end
  M->>A: the same again
  A-->>M: 200 duplicate
```

| Notification | Mangopay asked? | Event in the outbox |
| --- | --- | --- |
| `PAYIN_NORMAL_SUCCEEDED`, `PAYIN_NORMAL_FAILED`, pay-in `CREATED` | yes | with the pay-in and its new status |
| the same result as the one stored, pay-in already ended | no | one more, with the pay-in; the ledger credits once |
| the other result, pay-in already ended | no | none: answered `duplicate`; a success for a pay-in `FAILED` also writes a warning |
| another type about a pay-in of ours | no | with the pay-in as it is |
| a pay-in we do not know | no | without a pay-in; a success also writes a warning |
| `PAYIN_REFUND_*` | flow 7 | flow 7 |

**Stored.** `webhook_receipts`, `payins`, `payin_status_history` and `outbox`: all or nothing. Mangopay is asked before the
transaction, never inside.

**Safe to repeat.** The receipt is the primary key `event_key`, a hash of type, id and date (`eventIdOf`). The status only
changes from `CREATED`, so of two results the first stored wins, and the other one leaves no event.

| What fails | Answer to Mangopay | What is left | Again | Proved by |
| --- | --- | --- | --- | --- |
| Mangopay does not confirm, or is down | `502` or `504` | nothing | Mangopay for 3 days, then flow 5 | `integration/resilience/card-payin.spec.ts` |
| PostgreSQL | `503 STORAGE_UNAVAILABLE` | nothing | Mangopay, then flow 5 | `persistence/outbox.spec.ts` |
| More than 600 a minute from one address | `429 TOO_MANY_ATTEMPTS` | nothing | Mangopay, then flow 5 | `unit/payments-api/rate-limits.spec.ts` |
| Kafka | `200` | the event waits in the outbox | flow 4 | `e2e-persistence/outbox.e2e.spec.ts` |
| Kafka, with `memory` | `503 EVENT_BUS_UNAVAILABLE` | nothing, status undone | Mangopay, then flow 5 | `integration/resilience/event-bus-down.spec.ts`, `unit/payments-api/card-payin.spec.ts` |
| Process killed before the commit | none | nothing | Mangopay, then flow 5 | `support/suites/unit-of-work.suite.ts` (the rollback) |
| Process killed after the commit | none | everything | no need: the next one is a `duplicate` | `integration/events/webhook.spec.ts` |
| Notified before the pay-in is stored | `200` | the receipt, an event without a pay-in | flow 5, at once | `integration/resilience/card-payin.spec.ts` |
| Every notification lost | | `CREATED` | flow 5 | `persistence/payin-reconciliation.spec.ts` |

## 4. Outbox, Kafka, ledger

**Trigger.** A row of `outbox` without `published_at`. Each API instance runs a relay (`RelayOutbox`), every 200 ms when it
has nothing to do.

```mermaid
sequenceDiagram
  participant D as PostgreSQL (payments)
  participant R as Relay
  participant K as payments.events
  participant W as ledger-worker
  participant L as PostgreSQL (ledger)
  R->>D: 20 oldest events, one per resource, rows locked
  R->>K: one message, key = resource id
  K-->>R: stored by Kafka
  R->>D: published_at, commit
  K->>W: message
  W->>W: schema, key = resource id
  W->>L: processed event + entry + its two postings, one statement
  L->>L: at the commit, debits = credits or nothing is stored
  W->>K: commit the offset
```

| Event | Entry in the ledger | Postings |
| --- | --- | --- |
| `PAYIN_NORMAL_SUCCEEDED` with a pay-in `SUCCEEDED` | credit of the amount of the pay-in | debit `mangopay_clearing`, credit `beneficiary_payable` |
| `PAYIN_REFUND_SUCCEEDED` with a refund `SUCCEEDED` | debit of the amount of the refund | debit `beneficiary_payable`, credit `mangopay_clearing` |
| `PAYIN_NORMAL_FAILED`, `PAYIN_REFUND_FAILED`, any other, or without a pay-in | none, the event is only recorded | none |

`GET /balances` of the worker gives the balance of both accounts, always equal ([ADR 0017](adr/0017-double-entry-ledger.md)).

**States of an event.** Pending, published (purged after 30 days). In the ledger: `recorded`, `duplicate`,
`already-credited`, `already-debited`, or rejected (flow 9). A refund can be debited before its pay-in is credited: their
keys differ, and a sum does not mind.

**Safe to repeat.** At least once on the way, once in the ledger: `pk_processed_events` on the event id,
`uq_ledger_entries_payin_credit`, `uq_ledger_entries_refund_debit`.

| What fails | What is left | Again | Proved by |
| --- | --- | --- | --- |
| Kafka down | the events, in order | the relay, after a pause that doubles up to 5 s | `e2e-persistence/outbox.e2e.spec.ts`, `persistence/outbox.spec.ts` |
| Kafka refuses one message | it holds back its own resource, the others go on | the relay, for ever: [what to do](#an-event-that-kafka-always-refuses) | `persistence/relay.spec.ts` |
| No `KAFKA_BROKERS` (development only) | the events: the relay does not run, a warning says it at start-up | the relay, once a broker is set | `e2e-persistence/outbox.e2e.spec.ts`, `persistence/outbox.spec.ts` |
| API killed between Kafka and `published_at` | the rows, not published | any relay sends them again; the ledger ignores the duplicate | `e2e-persistence/outbox.e2e.spec.ts` |
| PostgreSQL of the API lost during a batch | the same | the same | `persistence/outbox.spec.ts` |
| Relay cut from the network | rows locked, then freed by PostgreSQL | any relay | `persistence/outbox.spec.ts` |
| PostgreSQL of the ledger down | the message in Kafka, offset not committed | the worker: kafkajs restarts its consumer | `e2e-persistence/outbox.e2e.spec.ts`, `unit/ledger-worker/ledger.spec.ts` |
| Worker killed between the entry and the offset | the entry | Kafka gives the message again: `duplicate` | `e2e/kafka.e2e.spec.ts` (the same message twice) |
| An entry without its postings, or not balanced (defect, or a worker older than the schema) | nothing: refused at the commit, the message goes to the rejected topic | [send it again](#send-them-again) once repaired | `persistence/double-entry.spec.ts` |
| The consumer cannot go on (right withdrawn, defect) | the messages in Kafka | the worker exits with 1, its supervisor starts it again | `unit/ledger-worker/kafka-runtime.spec.ts` |

### An event that Kafka always refuses

**Find it.** Each try writes `outbox not published, next try soon` with `reason`, `eventId`, `resourceId`, `requestId`, `attempts` and
`waitingSince`, never the payload. Kafka down: one line for each batch, whatever the event. One event refused for itself: the
same `eventId` again and again, its `attempts` growing while the others are published. In the database `payments`:

```sql
SELECT id, event_type, aggregate_id, attempts, created_at FROM app.outbox
WHERE published_at IS NULL ORDER BY attempts DESC LIMIT 20;
```

**Repair the cause** that `reason` gives (size accepted by the topic, right to write on it): the relay sends the event by itself, then
those that wait behind it. Nothing else to do.

**When it cannot be repaired**, and the next events of this resource must go: put this one aside by hand, with its `id`.

```sql
UPDATE app.outbox SET published_at = now() WHERE id = '...' AND published_at IS NULL;
```

It then never reaches the ledger: if it moved money, `LEDGER_GAP` stays. The row is deleted after 30 days; until then,
`published_at = NULL` gives it back to the relay.

## 5. Reconciliation of pay-ins

**Trigger.** Two of them. At once, when a pay-in has just been stored and a result was already notified for it
(`CatchUpPayin`), unless it has already ended. Then a pass every 5 minutes, in each API instance, on the pay-ins `CREATED` for 20 minutes to 7 days
(`ReconcilePayins`), 100 at most.

```mermaid
sequenceDiagram
  participant T as Timer, or flow 2
  participant A as payments-api
  participant D as PostgreSQL
  participant M as Mangopay
  T->>A: pass
  A->>D: pay-ins CREATED, 20 minutes to 7 days old
  loop one at a time
    A->>M: GET /payins/{id}, one attempt
    M-->>A: status, id, amount
    A->>D: status + history + event, one transaction
  end
  A->>D: how many are older than 7 days
  A->>A: warning in the logs if there are any
```

**States.** Those of flow 3. No receipt: nothing was notified.

**Safe to repeat.** The status only changes from `CREATED`, and only the one who changed it writes the event. The event id is
made of the type and the resource, never of a date: it is not the one of a notification (`readResultEvent`).

| What fails | What is left | Again | Proved by |
| --- | --- | --- | --- |
| Mangopay, for one pay-in | `CREATED`, a warning with our id | the next pass | `unit/payments-api/reconcile-payins.spec.ts` |
| Three failures in a row | the pass ends | the next pass, from where this one ended | `unit/payments-api/reconcile-payins.spec.ts` |
| Mangopay refuses our key or our rights (401, 403) | counts as one of these three failures; any other 4xx does not | the same | `unit/payments-api/reconciliation-refused.spec.ts` |
| Mangopay does not know it (404) | `CREATED`, told once per process | each pass | `unit/payments-api/reconcile-payins.spec.ts` |
| PostgreSQL | nothing changed | the next pass | `unit/payments-api/pass-loop.spec.ts` |
| Kafka | the event waits in the outbox; with `memory`, the status is undone | flow 4; the next pass | `unit/payments-api/reconcile-payins.spec.ts` |
| Process killed or stopped | what was committed; SIGTERM finishes the pay-in being read | the next pass | `persistence/payin-reconciliation.spec.ts` |
| Two instances, or a notification at the same moment | one change, one event | no need | `persistence/payin-reconciliation.spec.ts` |
| No result after 7 days | `CREATED`, counted by the logs and the dashboard | | `persistence/payin-reconciliation.spec.ts` |

## 6. Refund

**Trigger.** `POST /admin/payins/{id}/refunds` (`CreateRefund`), when `REFUNDS_ENABLED` allows it. The money leaves as soon
as Mangopay is asked, so the refund is stored first ([ADR 0015](adr/0015-refunds.md)).

```mermaid
sequenceDiagram
  actor N as Admin
  participant F as Front
  participant A as payments-api
  participant D as PostgreSQL
  participant M as Mangopay
  N->>F: amount, then confirms
  F->>A: POST refund, Idempotency-Key
  A->>D: lock the pay-in, check what is left, refund CREATED
  A->>M: refund, key made from our refund id
  M-->>A: id, status
  A->>D: status + id of Mangopay + event, one transaction
  A-->>F: 201, the refund as it is
```

### States of a refund

```mermaid
stateDiagram-v2
  [*] --> CREATED: stored, amount reserved
  CREATED --> CREATED: Mangopay gives its id, no result yet
  CREATED --> SUCCEEDED: Mangopay says so
  CREATED --> FAILED: Mangopay says so, or refuses the request
  SUCCEEDED --> [*]
  FAILED --> [*]
```

`CREATED` and `SUCCEEDED` count in what is already given back; only `FAILED` frees the amount.

**Stored.** Step 1: `refunds`, under a lock on the row of the pay-in. Step 3: `refunds` and `outbox` together. A refund that
Mangopay refused has no id there, and no event.

**Safe to repeat.** Towards us, `uq_refunds_request_key`, kept as long as the refund: the same key gives the refund as it is
and asks nothing. Towards Mangopay, a key made from our refund id. `uq_refunds_provider_refund_id`. The front keeps the key
in the tab until an answer (`RefundPayment`).

| What fails | What the admin sees | What is left | Again | Proved by |
| --- | --- | --- | --- | --- |
| Not refundable, or too much | `409 PAYIN_NOT_REFUNDABLE`, `422 REFUND_EXCEEDS_PAYIN` | nothing | the admin | `unit/payments-api/create-refund.spec.ts` |
| PostgreSQL, before step 1 ends | `503 STORAGE_UNAVAILABLE` | nothing, Mangopay not asked | the admin | `persistence/refund-cuts.spec.ts` |
| Killed between steps 1 and 2 | no answer | `CREATED` | flow 7: asked for the first time | `persistence/refund-cuts.spec.ts` |
| Mangopay: timeout, 5xx, 429, unreadable, 401, 403, 408 | `201`, `CREATED`, "in progress" | `CREATED`, amount reserved | flow 7 | `integration/resilience/refunds.spec.ts`, `unit/payments-api/mangopay-refund.spec.ts` |
| Mangopay refuses (another 4xx) | `201`, `FAILED` | `FAILED`, amount free | the admin | `integration/resilience/refunds.spec.ts`, `front/refund.spec.ts` |
| PostgreSQL, before step 3 | `201`, `CREATED` | the same | flow 7: same key, same refund | `persistence/refund-cuts.spec.ts` |
| Killed between steps 2 and 3 | no answer | the same | the same | `persistence/refunds.spec.ts` |
| Kafka | nothing | the event waits; with `memory`, `CREATED` | flow 4; flow 7 | `unit/payments-api/refund-results.spec.ts` |
| Two admins at once | one waits, then counts the other | never more than the pay-in | no need | `persistence/refund-cuts.spec.ts` |

## 7. Refund without an answer

**Trigger.** `PAYIN_REFUND_SUCCEEDED` or `PAYIN_REFUND_FAILED` on the same webhook (`ReceiveRefundNotification`), or a pass
every 5 minutes on the refunds `CREATED` for more than 5 minutes (`ReconcileRefunds`).

```mermaid
sequenceDiagram
  participant T as Notification or timer
  participant A as payments-api
  participant D as PostgreSQL
  participant M as Mangopay
  T->>A: look at this refund
  A->>D: refund, still CREATED?
  alt Mangopay has given an id
    A->>M: GET /refunds/{id}
    M-->>A: status, pay-in, amount
  else notified with an id we do not know
    A->>M: GET /refunds/{id}
    M-->>A: the same, and the Tag: for which refund of ours
  else no id, less than 23 h old
    A->>M: the same request, the same key
    M-->>A: the same refund
  end
  A->>D: status + id + event, one transaction
```

**Until when.** With an id: read for 7 days. Without one: asked for 23 hours, because Mangopay forgets a key after 24 and
would then give the money back a second time. After that, a notification still settles it, whenever it comes (`ReceiveUnknownRefund`).

**Safe to repeat.** Only a refund `CREATED` changes, and only the one who changed it writes the event: one event for one
result. A notification of a result already known is a `duplicate`.

| What fails | What is left | Again | Proved by |
| --- | --- | --- | --- |
| Mangopay does not confirm the notification | nothing changed, `502` or `504` | Mangopay, then the timer | `integration/resilience/refunds.spec.ts` |
| Mangopay, for the timer | `CREATED`, a warning | the next pass | `unit/payments-api/refund-results.spec.ts` |
| Notified before its id is stored, even after 23 h | nothing: settled at once, id, result and event together | no need | `persistence/late-refund.spec.ts` |
| Notified, but nothing says which of ours it is | nothing changed, an error with their ids | | `unit/payments-api/unknown-refund.spec.ts` |
| Notified, none of ours | the receipt, an event without a refund, a warning | | `unit/payments-api/unknown-refund.spec.ts` |
| PostgreSQL | nothing changed | Mangopay, the next pass | `persistence/refund-cuts.spec.ts` |
| Kafka | the event waits; with `memory`, the result is undone | flow 4; the next pass | `unit/payments-api/refund-results.spec.ts` |
| Killed or two instances | one result, one event | the next pass | `persistence/refunds.spec.ts` |
| No id after 23 h, no result after 7 days | `CREATED`, amount reserved, counted by the logs and the dashboard | | `persistence/refunds.spec.ts` |

Everything together, to the cent, with every accident at once: `persistence/refund-money.spec.ts`.

## 8. Dashboard

**Trigger.** `GET /admin/dashboard` (`ReadDashboard`). It changes nothing, so it can be asked again at will.

```mermaid
sequenceDiagram
  actor N as Admin
  participant A as payments-api
  participant W as ledger-worker
  participant D as PostgreSQL (payments)
  N->>A: GET /admin/dashboard, a period
  A->>W: GET /totals, one try of 2 s
  W-->>A: credits and debits since the beginning
  A->>D: figures, all seen at the same moment
  A->>A: gap = settled here - (credits - debits)
  A-->>N: figures, comparison, alerts
```

The ledger is read first: a result stored between the two readings is then a recent one, not a gap.

| Alert | Raised when |
| --- | --- |
| `FAILURE_RATE_HIGH` | more than 10 % of at least 10 finished pay-ins of the period failed |
| `PAYINS_WITHOUT_RESULT` | a pay-in is `CREATED` for more than 20 minutes |
| `REFUNDS_WITHOUT_RESULT` | a refund is `CREATED` for more than 5 minutes |
| `NOTIFICATIONS_MISSING` | the last 3 pay-ins that succeeded, or that failed, in 3 days at most, were settled without a notification |
| `LEDGER_GAP` | the gap is more than what was settled in the last 5 minutes |
| `LEDGER_UNAVAILABLE` | `LEDGER_URL` is not set, or the worker does not answer |

| What fails | What the admin sees | Again | Proved by |
| --- | --- | --- | --- |
| Worker or its database down, slow, unreadable | everything else, with `LEDGER_UNAVAILABLE` | the admin | `unit/payments-api/dashboard.spec.ts`, `front/dashboard.spec.ts` |
| PostgreSQL of the API | `503 STORAGE_UNAVAILABLE` | the admin | `karate/src/test/java/outage/database-down.feature` |
| Kafka late or down | `LEDGER_GAP` once the results are older than 5 minutes | flow 4 closes the gap | `persistence/dashboard.spec.ts` |
| Mangopay | nothing: not used here | | |

## 9. Rejected messages

**Trigger.** A message of `payments.events` that no retry can save (`ProcessPaymentEvent`).

```mermaid
sequenceDiagram
  participant K as payments.events
  participant W as ledger-worker
  participant L as PostgreSQL (ledger)
  participant Q as payments.events.dlq
  K->>W: message
  W->>W: JSON, schema, key, refund with its pay-in
  opt valid
    W->>L: record
    L-->>W: refused for ever (value or constraint)
  end
  W->>Q: the same message, with the reason and its origin
  W->>W: one line in the logs, one more in /stats
  W->>K: commit the offset
```

| Reason | Example |
| --- | --- |
| `invalid JSON` | empty or cut message |
| the errors of the schema | unknown block sent by an API more recent than the worker |
| `message key must equal resourceId` | another producer |
| `refund without its payin` | defect of the API |
| `refused by the ledger storage` | SQLSTATE 22 or 23 |

**Stored.** Nothing in the ledger. The message keeps its key and value; headers `error`, `original-topic`,
`original-partition`, `original-offset`, `x-request-id`, and `replays` once it has been replayed.

**Safe to repeat.** At least once: killed before the offset is committed, the worker puts the message aside a second time.

| What fails | What is left | Again | Proved by |
| --- | --- | --- | --- |
| The rejected topic is out of reach | the message in Kafka, offset not committed | the worker | `unit/ledger-worker/ledger.spec.ts` |
| A poison message | the message in `payments.events.dlq`, the partition goes on | an operator, once its cause is repaired | `e2e/kafka.e2e.spec.ts` |

Nobody reads `payments.events.dlq` by itself: when the message moved money, the dashboard shows it as `LEDGER_GAP`.

### Send them again

Once the cause is repaired (a worker brought up to date, for example), an operator sends them again (`ReplayDeadLetters`):

```bash
npm run -s dlq:replay                                  # lists them, sends nothing
npm run -s dlq:replay -- --send --message 0:12         # this one: partition 0, offset 12 of payments.events.dlq
npm run -s dlq:replay -- --send --all                  # every one that can pass
# in the container of the worker: node services/ledger-worker/src/main/dlq-replay.js
```

It needs `KAFKA_BROKERS`, and `KAFKA_TOPIC_PREFIX` or `KAFKA_TOPIC` when the worker has them. One JSON line for each message on the standard output:
position, reason, event id and type, request id, never the key nor the content.

| State | Meaning |
| --- | --- |
| `ready`, `sent` | valid: would be sent, or was |
| `left-aside` | not sent, `why` says it: still invalid, or refused again after a replay (then only `--message` sends it) |
| `already-replayed` | sent by an earlier run; with every message asked for, only counted |

| Exit code | Meaning |
| --- | --- |
| 0 | listed, or nothing is left to send |
| 1 | stopped before the end (Kafka): run it again |
| 2 | wrong options or settings, nothing read |
| 3 | finished, but a message was left aside, or there is none at this position |

Each message is first written on `payments.events`, then a mark is written behind it in `payments.events.dlq`.

| What fails | What is left | Again | Proved by |
| --- | --- | --- | --- |
| Stopped between the message and its mark | the message, sent but not marked | the next run sends it a second time: `duplicate` in the ledger | `unit/ledger-worker/dlq-replay.spec.ts` |
| Two runs at once | some messages sent twice | no need, for the same reason | |
| The event was already credited | nothing more in the ledger | no need | `e2e/dlq-replay.e2e.spec.ts` |
| Refused again by the ledger | a new message in `payments.events.dlq`, with `replays` | only an operator who names it: no loop | `unit/ledger-worker/dlq-replay.spec.ts` |
| Kafka down, or silent for 30 s | nothing sent, or a part and its marks | the operator: exit code 1 | `e2e/dlq-replay.e2e.spec.ts`, `unit/ledger-worker/dlq-replay.spec.ts` |

## What nobody repairs

These stay as they are until a person acts. The first three are decisions; each one is visible somewhere.

| Situation | Seen by | What a person can do |
| --- | --- | --- |
| Pay-in without a result after 7 days | logs, `PAYINS_WITHOUT_RESULT` | look in Mangopay; a notification sent again still settles it |
| Refund without an id after 23 h, or without a result after 7 days | logs, `REFUNDS_WITHOUT_RESULT` | look in Mangopay; if its notification comes again, it is settled; if Mangopay never made it, nothing can close it |
| Refund made in Mangopay itself, not here | one warning in the logs | nothing is recorded: the ledger keeps the money |
| Refund notified that may be several of ours, or made elsewhere with the amount of one of ours | one error in the logs, and `REFUNDS_WITHOUT_RESULT` while ours is `CREATED` | compare them in Mangopay |
| Refund given back by Mangopay, held here as `FAILED` | one line in the logs, nothing on the dashboard | compare it in Mangopay before giving its amount back again |
| Rejected message | logs of the worker, `/stats`, `LEDGER_GAP` if money moved | repair the cause, then `npm run dlq:replay` ([flow 9](#send-them-again)), before Kafka deletes it (retention of the topic) |
| Event that Kafka always refuses | logs, with its `attempts`; `LEDGER_GAP` if money moved | [repair the cause, or put it aside by hand](#an-event-that-kafka-always-refuses): its resource waits meanwhile |
| API with PostgreSQL but no `KAFKA_BROKERS` (development only) | a warning at start-up, then `LEDGER_GAP` | set it and start again: the events waited in the outbox |
| `memory`: worker restarted | `LEDGER_GAP` | the ledger is empty, and Kafka does not give again what was committed |
| `memory`: API restarted | warnings about unknown pay-ins | the pay-ins are lost, a paid one has no credit |

## Keep this page true

Whoever changes a step changes its section in the same pull request, with the test that proves it ([definition of
done](quality/definition-of-done.md), §5). `tests/architecture/flows-doc.spec.ts` fails when this page and the code disagree
on the states and their transitions, the topics, the event types, the alerts and the error codes, or when it names a file, a
class or a link that does not exist. It cannot tell whether a sentence is true: that is the review.
