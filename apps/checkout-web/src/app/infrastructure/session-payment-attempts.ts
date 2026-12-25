import type { PaymentAttempt, PaymentAttempts } from '../application/payment-attempts';

const KEY = 'payment-attempt';

/** Adapter: survives the trip to Mangopay and a reload, ends with the tab. No name, no email, no card in it. */
export class SessionPaymentAttempts implements PaymentAttempts {
  /** What this page knows, and the only copy when the browser refuses the storage. */
  private inMemory: PaymentAttempt | undefined;

  read(): PaymentAttempt | undefined {
    if (this.inMemory) return this.inMemory;
    try {
      const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
      return isAttempt(stored) ? stored : undefined;
    } catch {
      return undefined;
    }
  }

  save(attempt: PaymentAttempt): void {
    this.inMemory = attempt;
    ignoringRefusal(() => sessionStorage.setItem(KEY, JSON.stringify(attempt)));
  }

  clear(): void {
    this.inMemory = undefined;
    ignoringRefusal(() => sessionStorage.removeItem(KEY));
  }
}

/** Anybody can write in the storage of the browser: a damaged value is no attempt. */
function isAttempt(value: unknown): value is PaymentAttempt {
  if (typeof value !== 'object' || value === null) return false;
  const { payerId, amountInCents, key, paymentId } = value as Partial<Record<keyof PaymentAttempt, unknown>>;
  const texts = [payerId, key, paymentId ?? ''].every(text => typeof text === 'string');
  return texts && typeof amountInCents === 'number';
}

function ignoringRefusal(work: () => void): void {
  try {
    work();
  } catch {
    // private browsing or storage full: the copy in memory is enough until the page is left
  }
}
