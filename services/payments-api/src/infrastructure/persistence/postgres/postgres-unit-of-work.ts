import type { TransactionalStores, UnitOfWork } from '../../../application/ports/unit-of-work.js';
import type { PostgresDatabase } from './postgres-database.js';
import { PostgresOutbox } from './postgres-outbox.js';
import { PostgresPayinRepository } from './postgres-payin-repository.js';
import { PostgresWebhookDedupStore } from './postgres-webhook-dedup-store.js';

/** One unit of work = one transaction. */
export class PostgresUnitOfWork implements UnitOfWork {
  constructor(private readonly db: PostgresDatabase) {}

  run<T>(work: (stores: TransactionalStores) => Promise<T>): Promise<T> {
    return this.db.transaction(tx =>
      work({
        payins: new PostgresPayinRepository(tx),
        receipts: new PostgresWebhookDedupStore(tx),
        outbox: new PostgresOutbox(tx),
      }),
    );
  }
}
