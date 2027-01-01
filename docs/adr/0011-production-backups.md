# ADR 0011 — Production backups: point-in-time recovery, encrypted

Status: accepted as the target (2026-12-18), **not implemented**: this lab has no production database.

**Context.** The daily `pg_dump` of this repository loses up to 24 h of data and leaves readable files on the machine.
That is fine for a lab, not for payments: a lost payer or ledger entry cannot be rebuilt from Mangopay alone, and the
backups contain names and emails.

**Decision.** Before any real data is stored:

- **PITR**: a base backup every day and continuous archiving of the WAL (`archive_timeout` of 5 min at most). Target:
  RPO ≤ 5 min, RTO ≤ 1 h.
- **Encrypted** before leaving the server, key in a secret manager, separate from the backups.
- Stored in **another location and account** than the database, write-once, 35 days.
- The **restore drill** runs every month on a real backup, and an alert fires when the newest backup or WAL is too old.
- No real data until this exists. (2027-01-01: `config/env/` uses PostgreSQL, created for each deployment inside the runner and gone with it.)

**Alternatives rejected.** More frequent `pg_dump`: still loses the time between two dumps and loads the database.
A replica alone: it copies a wrong `DELETE` at once, so it is not a backup.

**Consequences.** Needs a managed PostgreSQL, or pgBackRest / WAL-G to operate. An erasure request (GDPR) reaches the
backups only when they expire: the retention above is also a personal-data decision.
