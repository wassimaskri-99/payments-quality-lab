import { PostgresAccountRepository } from '@payments-api/infrastructure/persistence/postgres/postgres-account-repository';
import { PostgresDatabase } from '@payments-api/infrastructure/persistence/postgres/postgres-database';
import { PostgresIdempotencyRecords } from '@payments-api/infrastructure/persistence/postgres/postgres-idempotency-records';
import { PostgresLoginAttempts } from '@payments-api/infrastructure/persistence/postgres/postgres-login-attempts';
import { PostgresPendingEvents } from '@payments-api/infrastructure/persistence/postgres/postgres-outbox';
import { PostgresPayerRepository } from '@payments-api/infrastructure/persistence/postgres/postgres-payer-repository';
import { PostgresSessionRepository } from '@payments-api/infrastructure/persistence/postgres/postgres-session-repository';
import { PostgresUnitOfWork } from '@payments-api/infrastructure/persistence/postgres/postgres-unit-of-work';
import type { PaymentEvent } from '@payments-api/domain/payment-event/payment-event';
import { adminSettings, poolSettings, sql } from '@support/database';
import { test } from '@support/persistence-test';
import { accountRepositorySuite } from '@support/suites/account-repository.suite';
import { idempotencyStoreSuite } from '@support/suites/idempotency-store.suite';
import { payerRepositorySuite } from '@support/suites/payer-repository.suite';
import { paymentListsSuite } from '@support/suites/payment-lists.suite';
import { refundRepositorySuite } from '@support/suites/refund-repository.suite';
import { sessionStorageSuite } from '@support/suites/session-storage.suite';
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
const people = () => ({
  unitOfWork: new PostgresUnitOfWork(db),
  payers: new PostgresPayerRepository(db),
  accounts: new PostgresAccountRepository(db),
  sessions: new PostgresSessionRepository(db),
  attempts: new PostgresLoginAttempts(db),
});
accountRepositorySuite(test, 'PostgreSQL', people);
sessionStorageSuite(test, 'PostgreSQL', people);
paymentListsSuite(test, 'PostgreSQL', people);
refundRepositorySuite(test, 'PostgreSQL', people);
