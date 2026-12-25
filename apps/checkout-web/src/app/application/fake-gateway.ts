import type { Payer } from '../domain/payer';
import type { PayerDraft } from '../domain/payer-draft';
import type { Payment } from '../domain/payment';
import type { PaymentAttempt, PaymentAttempts } from './payment-attempts';
import { type PaymentOrder, PaymentsFailure, type PaymentsGateway } from './payments-gateway';

export class FakeAttempts implements PaymentAttempts {
  private kept: readonly PaymentAttempt[] = [];
  readonly read = () => this.kept;
  readonly write = (attempts: readonly PaymentAttempt[]) => void (this.kept = attempts);
}

/** Fake for the tests: idempotent like payments-api, and failing on demand. */
export class FakeGateway implements PaymentsGateway {
  readonly keys: string[] = [];
  readonly orders: PaymentOrder[] = [];
  /** Number of times a payment was read. */
  paymentReads = 0;
  private readonly payments = new Map<string, Payment>();
  private readonly payers = new Map<string, Payer>();
  private readonly failures: PaymentsFailure[] = [];
  private held: { readonly until: Promise<void>; readonly failure: PaymentsFailure | undefined } | undefined;

  failNext(...failures: PaymentsFailure[]): void {
    this.failures.push(...failures);
  }

  /** The next call is answered only when the returned function is called. */
  holdNext(failure?: PaymentsFailure): () => void {
    let release!: () => void;
    this.held = { until: new Promise(resolve => (release = resolve)), failure };
    return release;
  }

  register(draft: PayerDraft, idempotencyKey: string): Promise<Payer> {
    this.keys.push(idempotencyKey);
    return this.answer(() => {
      const payer = this.payers.get(idempotencyKey) ?? { id: `usr_00000000000${this.payers.size + 1}`, ...draft };
      this.payers.set(idempotencyKey, payer);
      return payer;
    });
  }

  find(payerId: string): Promise<Payer> {
    return this.answer(() => {
      const payer = [...this.payers.values()].find(({ id }) => id === payerId);
      if (!payer) throw new PaymentsFailure('notFound');
      return payer;
    });
  }

  startPayment(order: PaymentOrder, idempotencyKey: string): Promise<Payment> {
    this.keys.push(idempotencyKey);
    return this.answer(() => {
      const known = this.payments.get(idempotencyKey);
      if (known) return known;
      this.orders.push(order);
      const id = `pay_00000000000${this.orders.length}`;
      const { payerId, amountInCents } = order;
      const redirectUrl = `https://pay/${id}`;
      const payment = { id, payerId, amountInCents, currency: 'EUR', status: 'CREATED', redirectUrl } as const;
      this.payments.set(idempotencyKey, payment);
      return payment;
    });
  }

  findPayment(paymentId: string): Promise<Payment> {
    this.paymentReads++;
    return this.answer(() => this.paymentEntry(paymentId)[1]);
  }

  /** Mangopay has notified the result. */
  settle(paymentId: string, changes: Pick<Payment, 'status' | 'failureCode'>): void {
    const [key, payment] = this.paymentEntry(paymentId);
    this.payments.set(key, { ...payment, ...changes });
  }

  private paymentEntry(paymentId: string): [string, Payment] {
    const entry = [...this.payments].find(([, { id }]) => id === paymentId);
    if (!entry) throw new PaymentsFailure('notFound');
    return entry;
  }

  private async answer<T>(result: () => T): Promise<T> {
    const { held } = this;
    this.held = undefined;
    await held?.until;
    const failure = held ? held.failure : this.failures.shift();
    if (failure) throw failure;
    return result();
  }
}
