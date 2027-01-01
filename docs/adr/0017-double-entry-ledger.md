# ADR 0017 — Double-entry ledger: two accounts, balanced by PostgreSQL at the commit

Status: accepted (2027-01-01).

**Context.** `ledger_entries` has one line per movement: a credit for a pay-in, a debit for a refund. It says what moved, not where the
money is, and nothing in it can show a mistake: a sum of single lines is always plausible. In double entry, each movement is written
on two accounts, and the debits must equal the credits.

**Decision.**

- **Two accounts, a closed list** (`ACCOUNT_TYPES` in `domain/ledger.ts`, a `CHECK` in the database, an enum in the contract):

  | Account | Type | Pay-in | Refund |
  | --- | --- | --- | --- |
  | `mangopay_clearing` | asset: money held by Mangopay for the platform | debit | credit |
  | `beneficiary_payable` | liability: money the platform owes to whoever the payers paid | credit | debit |

  Not `payer_funds`: in this domain the payer is the one who has paid, so the money is no longer theirs. The beneficiary has no id here:
  every pay-in credits the one platform wallet ([ADR 0006](0006-card-web-payin.md)). No fees: the system sends 0 and knows none.
- **`ledger_entries` stays the transaction**, unchanged, and so do `GET /entries` and `GET /totals`. Its `direction` is the one of the
  beneficiary. `ledger_postings` hangs on it: one row per account, primary key `(entry_id, account)`, `SELECT` and `INSERT` only.
- **The domain computes** the postings (`postingsOf`, pure); memory and PostgreSQL both call it. Event, entry and postings are one SQL statement:
  all or none, and nothing for a duplicate or an entry already made.
- **PostgreSQL decides.** Two constraint triggers, `DEFERRABLE INITIALLY DEFERRED`, check at the commit each entry that was touched: two postings
  at least, debits = credits = amount of the entry, all in its currency, the beneficiary in its direction and Mangopay in the other.
  An entry alone is refused, and so is a later change of a posting, even by the role of the migrations. SQLSTATE `23514`, so the
  worker sends the message to the DLQ with the name of the trigger instead of reading it for ever.
- **`GET /balances`** (`ledger-view`): debits, credits and balance of each account and currency. The balance is in the normal direction of the
  account, so both accounts show the same number. It is negative when a refund is recorded before its pay-in.
  The dashboard of payments-api does not read it: `GET /totals` already gives what it compares.
- **Migration.** Same transaction: table, triggers, then the postings of the entries already there, checked by the trigger itself.
  `down` drops them and loses nothing: they can be computed again from `ledger_entries`.

**Alternatives rejected.** *Two rows in `ledger_entries`*: changes `GET /entries`, `GET /totals` and its unique indexes. *Check in the code only*: a
script, a seed or a defect goes around it. *`CHECK` constraint*: sees one row, not a sum. *Both amounts in one row (`debit_account`,
`credit_account`)*: always balanced, without any trigger, but limited to two accounts: fees would need three. *Table of accounts*: two fixed values.
*`balanced: true` in the answer*: the reader can add the numbers, and should not have to believe us.

**Consequences.**

- **Deployment: stop the worker, migrate, start the new one.** A worker of before writes no posting: after the migration, each of its entries is
  refused and its message goes to the DLQ (`npm run dlq:replay` sends it again). A new worker before the migration only waits. To go back: stop, `down`, start the old one.
- Three checks per entry, by primary key. A third account needs a migration of the `CHECK` and of the function.
- Not covered: `TRUNCATE`, a disabled trigger, `session_replication_role`. All are refused to `ledger_app`.
- A full restore creates the triggers after the rows (`pg_restore`), so old rows are not checked again. A restore of the data alone must be one transaction.

Protected by: `tests/persistence/double-entry.spec.ts` (refusals at the commit, old rows), the suite shared by memory and PostgreSQL, `roles.spec.ts`,
`schema-drift.spec.ts`, and the restore drill, which compares triggers and functions and then tries to break the restored ledger.
