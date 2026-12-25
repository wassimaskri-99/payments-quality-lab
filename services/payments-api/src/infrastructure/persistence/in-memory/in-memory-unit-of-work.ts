import type { Outbox } from '../../../application/ports/outbox.js';
import type { TransactionalStores, UnitOfWork } from '../../../application/ports/unit-of-work.js';
import type { InMemoryPayerRepository } from '../in-memory-payer-repository.js';
import type { InMemoryAccounts } from './in-memory-accounts.js';
import { InMemoryPayinRepository, type PayinTable } from './in-memory-payin-repository.js';
import type { InMemoryReceipts } from './in-memory-receipts.js';
import type { InMemoryRefunds } from './in-memory-refunds.js';
import type { InMemorySessions } from './in-memory-sessions.js';
import { Journal } from './journal.js';
import { KeyedLocks } from './keyed-locks.js';

export interface InMemoryStores {
  readonly outbox: Outbox;
  readonly receipts: InMemoryReceipts;
  readonly payins: PayinTable;
  readonly payers: InMemoryPayerRepository;
  readonly accounts: InMemoryAccounts;
  readonly sessions: InMemorySessions;
  readonly refunds: InMemoryRefunds;
}

/**
 * Undone step by step when it fails. Two units wait for each other only on the same event, resource or pay-in.
 * Not isolated like PostgreSQL: another unit can read a change that is undone later.
 */
export class InMemoryUnitOfWork implements UnitOfWork {
  private readonly locks = new KeyedLocks();

  constructor(private readonly stores: InMemoryStores) {}

  async run<T>(work: (stores: TransactionalStores) => Promise<T>): Promise<T> {
    const { payins, payers, accounts, sessions, refunds, receipts } = this.stores;
    const journal = new Journal(this.locks);
    try {
      return await work({
        payers: payers.in(journal),
        accounts: accounts.in(journal),
        sessions: sessions.in(journal),
        payins: new InMemoryPayinRepository(payins, payers, journal, refunds),
        refunds: refunds.in(journal),
        receipts: receipts.in(journal),
        outbox: this.outboxIn(journal),
      });
    } catch (error) {
      journal.rollback();
      throw error;
    } finally {
      journal.releaseLocks();
    }
  }

  private outboxIn(journal: Journal): Outbox {
    return {
      add: async (event, ctx) => {
        await journal.lock(`resource:${event.resourceId}`); // events of one resource leave in order
        await this.stores.outbox.add(event, ctx);
      },
    };
  }
}
