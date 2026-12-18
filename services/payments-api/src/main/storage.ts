import type { PayerRepository } from '../application/ports/payer-repository.js';
import type { IdempotencyRecords } from '../infrastructure/idempotency/idempotency-records.js';
import { InMemoryIdempotencyRecords } from '../infrastructure/idempotency/in-memory-idempotency-records.js';
import { InMemoryPayerRepository } from '../infrastructure/persistence/in-memory-payer-repository.js';
import { type OnStorageProblem, PostgresDatabase } from '../infrastructure/persistence/postgres/postgres-database.js';
import { PostgresIdempotencyRecords } from '../infrastructure/persistence/postgres/postgres-idempotency-records.js';
import { PostgresPayerRepository } from '../infrastructure/persistence/postgres/postgres-payer-repository.js';
import type { DatabaseConfig } from './persistence-config.js';

export interface Storage {
  readonly payers: PayerRepository;
  readonly idempotencyRecords: IdempotencyRecords;
  isReady(): Promise<boolean>;
  close(): Promise<void>;
}

const CREATED = 201; // the only response POST /users keeps for a replay

/** Picks the storage adapters: PostgreSQL when a database is configured, otherwise this process's memory. */
export function createStorage(database: DatabaseConfig | undefined, onProblem: OnStorageProblem): Storage {
  if (!database) {
    return {
      payers: new InMemoryPayerRepository(),
      idempotencyRecords: new InMemoryIdempotencyRecords(),
      isReady: () => Promise.resolve(true),
      close: () => Promise.resolve(),
    };
  }
  const db = new PostgresDatabase(database, onProblem);
  return {
    payers: new PostgresPayerRepository(db),
    idempotencyRecords: new PostgresIdempotencyRecords(db, CREATED),
    isReady: () => db.isReady(),
    close: () => db.close(),
  };
}
