import type { TransactionalStores, UnitOfWork } from '../../../application/ports/unit-of-work.js';
import { PostgresAccountRepository } from './postgres-account-repository.js';
import type { PostgresDatabase } from './postgres-database.js';
import { PostgresOutbox } from './postgres-outbox.js';
import { PostgresPayerRepository } from './postgres-payer-repository.js';
import { PostgresPayinRepository } from './postgres-payin-repository.js';
import { PostgresRefundRepository } from './postgres-refund-repository.js';
import { PostgresSessionRepository } from './postgres-session-repository.js';
import { PostgresWebhookDedupStore } from './postgres-webhook-dedup-store.js';

/** One unit of work = one transaction. */
export class PostgresUnitOfWork implements UnitOfWork {
  constructor(private readonly db: PostgresDatabase) {}

  run<T>(work: (stores: TransactionalStores) => Promise<T>): Promise<T> {
    return this.db.transaction(tx =>
      work({
        payers: new PostgresPayerRepository(tx),
        accounts: new PostgresAccountRepository(tx),
        sessions: new PostgresSessionRepository(tx),
        payins: new PostgresPayinRepository(tx),
        refunds: new PostgresRefundRepository(tx),
        receipts: new PostgresWebhookDedupStore(tx),
        outbox: new PostgresOutbox(tx),
      }),
    );
  }
}
