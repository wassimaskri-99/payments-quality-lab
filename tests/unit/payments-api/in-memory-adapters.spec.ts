import { test } from '@playwright/test';
import { InMemoryIdempotencyRecords } from '@payments-api/infrastructure/idempotency/in-memory-idempotency-records';
import { InMemoryPayerRepository } from '@payments-api/infrastructure/persistence/in-memory-payer-repository';
import { idempotencyStoreSuite } from '@support/suites/idempotency-store.suite';
import { payerRepositorySuite } from '@support/suites/payer-repository.suite';

// The same suites run against PostgreSQL in tests/persistence.
const records = new InMemoryIdempotencyRecords();
idempotencyStoreSuite(test, 'memory', () => records);

const payers = new InMemoryPayerRepository();
payerRepositorySuite(test, 'memory', () => payers);
