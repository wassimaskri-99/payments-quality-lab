import type { AccountRepository } from './account-repository.js';
import type { Outbox } from './outbox.js';
import type { PayerRepository } from './payer-repository.js';
import type { PayinRepository } from './payin-repository.js';
import type { RefundRepository } from './refund-repository.js';
import type { SessionRepository } from './session-repository.js';
import type { WebhookDedupStore } from './webhook-dedup-store.js';

/** Stores whose writes belong to one unit of work. Valid only inside `run`. */
export interface TransactionalStores {
  readonly payers: Pick<PayerRepository, 'save'>;
  readonly accounts: AccountRepository;
  readonly sessions: Pick<SessionRepository, 'closeAllOf'>;
  readonly payins: PayinRepository;
  readonly refunds: RefundRepository;
  readonly receipts: WebhookDedupStore;
  readonly outbox: Outbox;
}

export interface UnitOfWork {
  /** Everything `work` writes is stored when it resolves, nothing when it rejects. No network call inside. */
  run<T>(work: (stores: TransactionalStores) => Promise<T>): Promise<T>;
}
