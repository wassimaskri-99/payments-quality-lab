import { PostgresDatabase } from '@payments-api/infrastructure/persistence/postgres/postgres-database';
import { PostgresIdempotencyRecords } from '@payments-api/infrastructure/persistence/postgres/postgres-idempotency-records';
import { PostgresPayerRepository } from '@payments-api/infrastructure/persistence/postgres/postgres-payer-repository';
import { poolSettings } from '@support/database';
import { test } from '@support/persistence-test';
import { idempotencyStoreSuite } from '@support/suites/idempotency-store.suite';
import { payerRepositorySuite } from '@support/suites/payer-repository.suite';

// The suites of tests/unit/payments-api/in-memory-adapters.spec.ts, against PostgreSQL with the role app.
let db: PostgresDatabase;
test.beforeAll(({ database }) => {
  db = new PostgresDatabase(poolSettings(database), () => undefined);
});
test.afterAll(() => db.close());

idempotencyStoreSuite(test, 'PostgreSQL', () => new PostgresIdempotencyRecords(db, 201));
payerRepositorySuite(test, 'PostgreSQL', () => new PostgresPayerRepository(db));
