# ADR 0010 — PostgreSQL with `pg` and SQL migrations, without a query builder

Status: accepted (2026-12-18)

**Context.** Payers and idempotency keys must survive a restart. payments-api needs about ten short queries.

**Decision.**

- **PostgreSQL 18**, one database per service, schema `app`. Two roles per service: `*_migrator` (DDL) and `*_app`
  (only the rights granted by each migration). No role can connect to the database of the other service.
- **`pg`**, only inside `infrastructure/persistence/postgres/` (rule `pg-only-in-the-postgres-adapter`). Row types are
  written by hand, one mapper per table, parameters always bound.
- **`node-pg-migrate`** with plain SQL files (`-- Up Migration` / `-- Down Migration`), a tracking table and a lock.
  It is a development dependency: migrations run from the repository (`npm run db:migrate`), never when the API starts.
- `PERSISTENCE=memory` stays the default, so the API and most tests run without Docker. The same contract suites run
  against both storages.

**Alternatives rejected.** An ORM (Prisma, TypeORM): hides the SQL that carries the guarantees (`ON CONFLICT`, CHECK).
Kysely: typed queries, but one more layer for ten queries. Flyway or Liquibase: a Java tool for a Node service.
Migrations at start-up: the API would need DDL rights, and two instances would race.

**Would change our mind.** More than 30 queries, or queries built dynamically (filters, sorting): evaluate Kysely again.
**Reached (2026-12-25)**: 56 statements in payments-api, and one list with 11 optional filters, still one fixed statement
(`postgres-payin-repository.ts`). To be decided by the owner; until then, the decision above stands.
Migrations run from a deployment without the repository: build a migration image.

**Consequences.** A wrong column name is found by the tests against PostgreSQL, not by the compiler.
`tests/persistence/schema-drift.spec.ts` keeps `docs/data/schema.md` true.
