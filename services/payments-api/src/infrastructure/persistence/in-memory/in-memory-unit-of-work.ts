import type { PayerRepository } from '../../../application/ports/payer-repository.js';
import type { TransactionalStores, UnitOfWork } from '../../../application/ports/unit-of-work.js';
import type { InMemoryEvents } from './in-memory-events.js';
import { InMemoryPayinRepository, type PayinTable } from './in-memory-payin-repository.js';
import { Journal } from './journal.js';

/** One unit of work at a time, undone step by step when it fails. */
export class InMemoryUnitOfWork implements UnitOfWork {
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly events: InMemoryEvents,
    private readonly payins: PayinTable,
    private readonly payers: Pick<PayerRepository, 'findById'>,
  ) {}

  run<T>(work: (stores: TransactionalStores) => Promise<T>): Promise<T> {
    const result = this.last.then(() => this.attempt(work));
    this.last = result.catch(() => undefined); // the caller gets the error; the next one must still run
    return result;
  }

  private async attempt<T>(work: (stores: TransactionalStores) => Promise<T>): Promise<T> {
    const journal = new Journal();
    try {
      const result = await work({
        payins: new InMemoryPayinRepository(this.payins, this.payers, journal),
        receipts: this.events.receiptsIn(journal),
        outbox: this.events.outboxIn(journal),
      });
      journal.commit();
      return result;
    } catch (error) {
      journal.rollback();
      throw error;
    }
  }
}
