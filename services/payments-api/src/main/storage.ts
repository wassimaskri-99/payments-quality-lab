import type { AccountRepository } from '../application/ports/account-repository.js';
import type { PaymentEventPublisher } from '../application/ports/event-publisher.js';
import type { PayerRepository } from '../application/ports/payer-repository.js';
import type { PendingEvents } from '../application/ports/outbox.js';
import type { UnitOfWork } from '../application/ports/unit-of-work.js';
import type { IdempotencyRecords } from '../infrastructure/idempotency/idempotency-records.js';
import { InMemoryIdempotencyRecords } from '../infrastructure/idempotency/in-memory-idempotency-records.js';
import { DirectOutbox } from '../infrastructure/messaging/direct-outbox.js';
import { InMemoryPayerRepository } from '../infrastructure/persistence/in-memory-payer-repository.js';
import { InMemoryAccounts } from '../infrastructure/persistence/in-memory/in-memory-accounts.js';
import { InMemoryReceipts } from '../infrastructure/persistence/in-memory/in-memory-receipts.js';
import { InMemoryUnitOfWork } from '../infrastructure/persistence/in-memory/in-memory-unit-of-work.js';
import { PostgresAccountRepository } from '../infrastructure/persistence/postgres/postgres-account-repository.js';
import { type OnStorageProblem, PostgresDatabase } from '../infrastructure/persistence/postgres/postgres-database.js';
import { PostgresIdempotencyRecords } from '../infrastructure/persistence/postgres/postgres-idempotency-records.js';
import { PostgresPayerRepository } from '../infrastructure/persistence/postgres/postgres-payer-repository.js';
import { PostgresPendingEvents } from '../infrastructure/persistence/postgres/postgres-outbox.js';
import { PostgresUnitOfWork } from '../infrastructure/persistence/postgres/postgres-unit-of-work.js';
import type { DatabaseConfig } from './persistence-config.js';

export interface Storage {
  readonly unitOfWork: UnitOfWork;
  /** Accepted events waiting for the relay; undefined in memory, where an event is published before it is accepted. */
  readonly pendingEvents: PendingEvents | undefined;
  /** Deletes the webhook receipts and published events older than `before`; returns how many. */
  purgeEvents(before: Date): Promise<number>;
  readonly payers: PayerRepository;
  /** Reads outside a unit of work. */
  readonly accounts: Pick<AccountRepository, 'findByEmail'>;
  readonly idempotencyRecords: IdempotencyRecords;
  isReady(): Promise<boolean>;
  close(): Promise<void>;
}

const CREATED = 201; // the only response POST /users, /accounts and /payins keep for a replay

/** Picks the storage adapters: PostgreSQL when a database is configured, otherwise this process's memory. */
export function createStorage(
  database: DatabaseConfig | undefined,
  publisher: PaymentEventPublisher,
  onProblem: OnStorageProblem,
): Storage {
  if (!database) {
    const payers = new InMemoryPayerRepository();
    const accounts = new InMemoryAccounts(payers);
    const receipts = new InMemoryReceipts();
    const outbox = new DirectOutbox(publisher);
    return {
      payers,
      accounts,
      unitOfWork: new InMemoryUnitOfWork({ outbox, receipts, payins: new Map(), payers, accounts }),
      pendingEvents: undefined,
      purgeEvents: before => receipts.purge(before),
      idempotencyRecords: new InMemoryIdempotencyRecords(),
      isReady: () => Promise.resolve(true),
      close: () => Promise.resolve(),
    };
  }
  const db = new PostgresDatabase(database, onProblem);
  const pendingEvents = new PostgresPendingEvents(db);
  return {
    payers: new PostgresPayerRepository(db),
    accounts: new PostgresAccountRepository(db),
    unitOfWork: new PostgresUnitOfWork(db),
    pendingEvents,
    purgeEvents: before => pendingEvents.purge(before),
    idempotencyRecords: new PostgresIdempotencyRecords(db, CREATED),
    isReady: () => db.isReady(),
    close: () => db.close(),
  };
}
