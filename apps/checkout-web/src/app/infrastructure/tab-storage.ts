import type { PaymentAttempt, PaymentAttempts } from '../application/payment-attempts';
import type { RefundIntention, RefundIntentions } from '../application/refund-intentions';
import type { TabOwner } from '../application/tab-memory';

/** A list that survives the trip to Mangopay and a reload, and ends with the tab. */
class TabList<T> {
  /** What the browser refused to store (private browsing, storage full): enough until the page is left. */
  private refused: readonly T[] | undefined;

  constructor(
    private readonly key: string,
    private readonly isItem: (value: unknown) => value is T,
  ) {}

  read(): readonly T[] {
    if (this.refused) return this.refused;
    try {
      const stored: unknown = JSON.parse(sessionStorage.getItem(this.key) ?? '[]');
      return Array.isArray(stored) ? stored.filter(this.isItem) : [];
    } catch {
      return [];
    }
  }

  write(items: readonly T[]): void {
    try {
      sessionStorage.setItem(this.key, JSON.stringify(items));
      this.refused = undefined;
    } catch {
      this.refused = items;
    }
  }
}

/** Adapter: no name, no email, no card in it. */
export class SessionPaymentAttempts extends TabList<PaymentAttempt> implements PaymentAttempts {
  constructor() {
    super('payment-attempt', isAttempt);
  }
}

/** Adapter: the refunds without an answer. Our numbers and an amount only. */
export class SessionRefundIntentions extends TabList<RefundIntention> implements RefundIntentions {
  constructor() {
    super('refund-intention', isIntention);
  }
}

/** Adapter: the number of the account, which says nothing of the person. */
export class SessionTabOwner implements TabOwner {
  private readonly stored = new TabList('tab-owner', isText);

  read(): string | undefined {
    return this.stored.read()[0];
  }

  write(accountId: string | undefined): void {
    this.stored.write(accountId === undefined ? [] : [accountId]);
  }
}

const isText = (value: unknown): value is string => typeof value === 'string';

/** Anybody can write in the storage of the browser: a damaged value is no attempt. */
function isAttempt(value: unknown): value is PaymentAttempt {
  if (typeof value !== 'object' || value === null) return false;
  const { payerId, amountInCents, key, paymentId = '' } = value as Partial<Record<keyof PaymentAttempt, unknown>>;
  return [payerId, key, paymentId].every(isText) && typeof amountInCents === 'number';
}

function isIntention(value: unknown): value is RefundIntention {
  if (typeof value !== 'object' || value === null) return false;
  const { paymentId, amountInCents, key } = value as Partial<Record<keyof RefundIntention, unknown>>;
  return [paymentId, key].every(isText) && typeof amountInCents === 'number';
}
