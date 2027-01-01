import type { AccountRepository } from '../application/ports/account-repository.js';
import type { LoginAttempts } from '../application/ports/login-attempts.js';
import type { SessionRepository } from '../application/ports/session-repository.js';
import type { DashboardFigures } from '../application/ports/dashboard-figures.js';
import type { PaymentEventPublisher } from '../application/ports/event-publisher.js';
import type { PayerRepository } from '../application/ports/payer-repository.js';
import type { PendingEvents } from '../application/ports/outbox.js';
import type { UnitOfWork } from '../application/ports/unit-of-work.js';
import type { IdempotencyRecords } from '../infrastructure/idempotency/idempotency-records.js';
import { InMemoryIdempotencyRecords } from '../infrastructure/idempotency/in-memory-idempotency-records.js';
import { DirectOutbox } from '../infrastructure/messaging/direct-outbox.js';
import { InMemoryPayerRepository } from '../infrastructure/persistence/in-memory-payer-repository.js';
import { InMemoryAccounts } from '../infrastructure/persistence/in-memory/in-memory-accounts.js';
import { InMemoryDashboardFigures } from '../infrastructure/persistence/in-memory/in-memory-dashboard-figures.js';
import type { PayinTable } from '../infrastructure/persistence/in-memory/in-memory-payin-repository.js';
import { InMemoryLoginAttempts } from '../infrastructure/persistence/in-memory/in-memory-login-attempts.js';
import { InMemoryRefunds } from '../infrastructure/persistence/in-memory/in-memory-refunds.js';
import { InMemorySessions } from '../infrastructure/persistence/in-memory/in-memory-sessions.js';
import { InMemoryReceipts } from '../infrastructure/persistence/in-memory/in-memory-receipts.js';
import { InMemoryUnitOfWork } from '../infrastructure/persistence/in-memory/in-memory-unit-of-work.js';
import { PostgresAccountRepository } from '../infrastructure/persistence/postgres/postgres-account-repository.js';
import { type OnStorageProblem, PostgresDatabase } from '../infrastructure/persistence/postgres/postgres-database.js';
import { PostgresIdempotencyRecords } from '../infrastructure/persistence/postgres/postgres-idempotency-records.js';
import { PostgresPayerRepository } from '../infrastructure/persistence/postgres/postgres-payer-repository.js';
import { PostgresPendingEvents } from '../infrastructure/persistence/postgres/postgres-outbox.js';
import { PostgresDashboardFigures } from '../infrastructure/persistence/postgres/postgres-dashboard-figures.js';
import { PostgresLoginAttempts } from '../infrastructure/persistence/postgres/postgres-login-attempts.js';
import { PostgresSessionRepository } from '../infrastructure/persistence/postgres/postgres-session-repository.js';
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
  readonly sessions: SessionRepository;
  readonly attempts: LoginAttempts;
  readonly figures: DashboardFigures;
  readonly idempotencyRecords: IdempotencyRecords;
  isReady(): Promise<boolean>;
  close(): Promise<void>;
}

const CREATED = 201; // the only response POST /users, /accounts and /payins keep for a replay

function inMemoryStorage(publisher: PaymentEventPublisher): Storage {
  const payers = new InMemoryPayerRepository();
  const accounts = new InMemoryAccounts(payers);
  const sessions = new InMemorySessions(accounts);
  const payins: PayinTable = new Map();
  const refunds = new InMemoryRefunds();
  const receipts = new InMemoryReceipts();
  const outbox = new DirectOutbox(publisher);
  return {
    payers,
    accounts,
    sessions,
    attempts: new InMemoryLoginAttempts(),
    unitOfWork: new InMemoryUnitOfWork({ outbox, receipts, payins, payers, accounts, sessions, refunds }),
    figures: new InMemoryDashboardFigures(payins, refunds, receipts),
    pendingEvents: undefined,
    purgeEvents: before => receipts.purge(before),
    idempotencyRecords: new InMemoryIdempotencyRecords(),
    isReady: () => Promise.resolve(true),
    close: () => Promise.resolve(),
  };
}

/** Picks the storage adapters: PostgreSQL when a database is configured, otherwise this process's memory. */
export function createStorage(
  database: DatabaseConfig | undefined,
  publisher: PaymentEventPublisher,
  onProblem: OnStorageProblem,
): Storage {
  if (!database) return inMemoryStorage(publisher);
  const db = new PostgresDatabase(database, onProblem);
  const pendingEvents = new PostgresPendingEvents(db);
  return {
    payers: new PostgresPayerRepository(db),
    accounts: new PostgresAccountRepository(db),
    sessions: new PostgresSessionRepository(db),
    attempts: new PostgresLoginAttempts(db),
    unitOfWork: new PostgresUnitOfWork(db),
    figures: new PostgresDashboardFigures(db),
    pendingEvents,
    purgeEvents: before => pendingEvents.purge(before),
    idempotencyRecords: new PostgresIdempotencyRecords(db, CREATED),
    isReady: () => db.isReady(),
    close: () => db.close(),
  };
}
