import { PostgresAccountRepository } from '@payments-api/infrastructure/persistence/postgres/postgres-account-repository';
import { PostgresDatabase } from '@payments-api/infrastructure/persistence/postgres/postgres-database';
import { PostgresIdempotencyRecords } from '@payments-api/infrastructure/persistence/postgres/postgres-idempotency-records';
import { PostgresPendingEvents } from '@payments-api/infrastructure/persistence/postgres/postgres-outbox';
import { PostgresPayerRepository } from '@payments-api/infrastructure/persistence/postgres/postgres-payer-repository';
import { PostgresUnitOfWork } from '@payments-api/infrastructure/persistence/postgres/postgres-unit-of-work';
import type { PaymentEvent } from '@payments-api/domain/payment-event/payment-event';
import { adminSettings, poolSettings, sql } from '@support/database';
import { test } from '@support/persistence-test';
import { accountRepositorySuite } from '@support/suites/account-repository.suite';
import { idempotencyStoreSuite } from '@support/suites/idempotency-store.suite';
import { payerRepositorySuite } from '@support/suites/payer-repository.suite';
import { unitOfWorkSuite } from '@support/suites/unit-of-work.suite';

// The suites of tests/unit/payments-api/in-memory-adapters.spec.ts, against PostgreSQL with the role app.
let db: PostgresDatabase;
test.beforeAll(({ database }) => {
  db = new PostgresDatabase(poolSettings(database), () => undefined);
});
test.beforeEach(async ({ database }) => {
  await sql(adminSettings(database), 'TRUNCATE app.outbox, app.webhook_receipts');
});
test.afterAll(() => db.close());

idempotencyStoreSuite(test, 'PostgreSQL', () => new PostgresIdempotencyRecords(db, 201));
payerRepositorySuite(test, 'PostgreSQL', () => new PostgresPayerRepository(db));
unitOfWorkSuite(test, 'PostgreSQL', () => {
  const pendingEvents = new PostgresPendingEvents(db);
  return {
    unitOfWork: new PostgresUnitOfWork(db),
    published: async () => {
      const events: PaymentEvent[] = [];
      const publish = async (event: PaymentEvent) => void events.push(event);
      while ((await pendingEvents.publishBatch(10, publish)).published > 0); // one event per resource at a time
      return events;
    },
    payers: new PostgresPayerRepository(db),
    purgeEvents: before => pendingEvents.purge(before),
  };
});
accountRepositorySuite(test, 'PostgreSQL', () => ({
  unitOfWork: new PostgresUnitOfWork(db),
  payers: new PostgresPayerRepository(db),
  accounts: new PostgresAccountRepository(db),
}));
