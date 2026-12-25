import type { PaymentAttempts } from './payment-attempts';
import type { RefundIntentions } from './refund-intentions';

/** Port: the account whose attempts are kept in this tab. Its id only, never a name or an e-mail. */
export interface TabOwner {
  read(): string | undefined;
  write(accountId: string | undefined): void;
}

/**
 * What this tab remembers for one person: payments and refunds without an answer. They outlive a session that ends by
 * itself, because the same person signs in again and must not pay twice; they never pass to somebody else.
 */
export class TabMemory {
  constructor(
    private readonly owner: TabOwner,
    private readonly attempts: PaymentAttempts,
    private readonly intentions: RefundIntentions,
  ) {}

  belongsTo(accountId: string): void {
    if (this.owner.read() !== accountId) this.clear();
    this.owner.write(accountId);
  }

  clear(): void {
    this.attempts.write([]);
    this.intentions.write([]);
    this.owner.write(undefined);
  }
}
