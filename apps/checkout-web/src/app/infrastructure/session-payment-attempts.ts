import type { Attempts, PaymentAttempt, PaymentAttempts } from '../application/payment-attempts';

const KEY = 'payment-attempt';

/** Adapter: survives the trip to Mangopay and a reload, ends with the tab. No name, no email, no card in it. */
export class SessionPaymentAttempts implements PaymentAttempts {
  /** What the browser refused to store (private browsing, storage full): enough until the page is left. */
  private refused: Attempts | undefined;

  read(): Attempts {
    if (this.refused) return this.refused;
    try {
      const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '[]');
      return Array.isArray(stored) ? stored.filter(isAttempt) : [];
    } catch {
      return [];
    }
  }

  write(attempts: Attempts): void {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(attempts));
      this.refused = undefined;
    } catch {
      this.refused = attempts;
    }
  }
}

/** Anybody can write in the storage of the browser: a damaged value is no attempt. */
function isAttempt(value: unknown): value is PaymentAttempt {
  if (typeof value !== 'object' || value === null) return false;
  const { payerId, amountInCents, key, paymentId = '' } = value as Partial<Record<keyof PaymentAttempt, unknown>>;
  const texts = [payerId, key, paymentId].every(text => typeof text === 'string');
  return texts && typeof amountInCents === 'number';
}
