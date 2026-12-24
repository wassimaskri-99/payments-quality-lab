import type { PaymentAttempt, PaymentAttempts } from '../application/payment-attempts';

const KEY = 'payment-attempt';

/** Adapter: survives the trip to Mangopay and a reload, ends with the tab. No name, no email, no card in it. */
export class SessionPaymentAttempts implements PaymentAttempts {
  /** Used alone when the browser refuses the storage. */
  private inMemory: PaymentAttempt | undefined;

  read(): PaymentAttempt | undefined {
    try {
      const stored = sessionStorage.getItem(KEY);
      return stored === null ? undefined : (JSON.parse(stored) as PaymentAttempt);
    } catch {
      return this.inMemory;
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

function ignoringRefusal(work: () => void): void {
  try {
    work();
  } catch {
    // private browsing or storage full: the copy in memory is enough until the page is left
  }
}
