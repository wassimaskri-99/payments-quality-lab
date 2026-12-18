import { test } from '@playwright/test';
import { InMemoryIdempotencyRecords } from '@payments-api/infrastructure/idempotency/in-memory-idempotency-records';
import { InMemoryEvents } from '@payments-api/infrastructure/persistence/in-memory/in-memory-events';
import { InMemoryUnitOfWork } from '@payments-api/infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { InMemoryPayerRepository } from '@payments-api/infrastructure/persistence/in-memory-payer-repository';
import { idempotencyStoreSuite } from '@support/suites/idempotency-store.suite';
import { payerRepositorySuite } from '@support/suites/payer-repository.suite';
import { unitOfWorkSuite, type EventStorage } from '@support/suites/unit-of-work.suite';

// The same suites run against PostgreSQL in tests/persistence.
const records = new InMemoryIdempotencyRecords();
idempotencyStoreSuite(test, 'memory', () => records);

const payers = new InMemoryPayerRepository();
payerRepositorySuite(test, 'memory', () => payers);

let storage: EventStorage;
test.beforeEach(() => {
  const events = new InMemoryEvents();
  storage = {
    unitOfWork: new InMemoryUnitOfWork(events, new Map(), payers),
    pendingEvents: events,
    payers,
    purgeEvents: before => events.purge(before),
  };
});
unitOfWorkSuite(test, 'memory', () => storage);
