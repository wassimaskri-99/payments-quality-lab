import type { PasswordChange } from '../domain/password-change';
import type { Payer } from '../domain/payer';
import type { AccountDraft } from '../domain/payer-draft';
import type { Payment, Status } from '../domain/payment';
import type { Session } from '../domain/session';
import type { AccountsGateway, Credentials } from './accounts-gateway';
import type { PaymentAttempt, PaymentAttempts } from './payment-attempts';
import { type PaymentOrder, PaymentsFailure, type PaymentsGateway } from './payments-gateway';
import type { RefundIntention, RefundIntentions } from './refund-intentions';
import type { Page } from '../domain/page';

import type { TabOwner } from './tab-memory';

export class FakeAttempts implements PaymentAttempts {
  private kept: readonly PaymentAttempt[] = [];
  readonly read = () => this.kept;
  readonly write = (attempts: readonly PaymentAttempt[]) => void (this.kept = attempts);
}

export class FakeIntentions implements RefundIntentions {
  private kept: readonly RefundIntention[] = [];
  readonly read = () => this.kept;
  readonly write = (intentions: readonly RefundIntention[]) => void (this.kept = intentions);
}

export class FakeOwner implements TabOwner {
  private accountId: string | undefined;
  readonly read = () => this.accountId;
  readonly write = (accountId: string | undefined) => void (this.accountId = accountId);
}

/** The date of everything the fakes make. */
export const FAKE_DATE = '2026-12-17T15:00:00.000Z';
const PAGE_SIZE = 2;

/** A page of a fake list: the cursor is the position of the next item. */
export function pageOf<T>(items: readonly T[], after = '0'): Page<T> {
  const start = Number(after);
  const end = start + PAGE_SIZE;
  return { items: items.slice(start, end), next: end < items.length ? String(end) : undefined };
}

/** Answers of a fake: failing on demand, late on demand. */
export class FakeAnswers {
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

  protected async answer<T>(result: () => T): Promise<T> {
    const { held } = this;
    this.held = undefined;
    await held?.until;
    const failure = held ? held.failure : this.failures.shift();
    if (failure) throw failure;
    return result();
  }
}

/** Fake for the tests: idempotent like payments-api. */
export class FakeGateway extends FakeAnswers implements PaymentsGateway, AccountsGateway {
  readonly keys: string[] = [];
  readonly orders: PaymentOrder[] = [];
  /** Number of times a payment was read. */
  paymentReads = 0;
  private readonly payments = new Map<string, Payment>();
  private readonly payers = new Map<string, Payer>();
  private readonly passwords = new Map<string, string>();
  private signedIn: Session | undefined;

  createAccount({ password, ...details }: AccountDraft, idempotencyKey: string): Promise<Payer> {
    this.keys.push(idempotencyKey);
    return this.answer(() => {
      const known = this.payers.get(idempotencyKey);
      if (known && this.passwords.get(known.email) !== password) throw new PaymentsFailure('keyReused');
      if (known) return known;
      if (this.passwords.has(details.email)) throw new PaymentsFailure('emailTaken');
      const payer = { id: `usr_00000000000${this.payers.size + 1}`, ...details, createdAt: FAKE_DATE };
      this.payers.set(idempotencyKey, payer);
      this.passwords.set(details.email, password);
      return payer;
    });
  }

  signIn({ email, password }: Credentials): Promise<Session> {
    return this.answer(() => {
      const payer = [...this.payers.values()].find(known => known.email === email);
      if (!payer || this.passwords.get(email) !== password) throw new PaymentsFailure('wrongCredentials');
      const accountId = payer.id.replace('usr', 'acc');
      return (this.signedIn = { role: 'user', accountId, email, payerId: payer.id });
    });
  }

  signOut(): Promise<void> {
    return this.answer(() => (this.signedIn = undefined));
  }

  changePassword({ current, next }: PasswordChange): Promise<void> {
    return this.answer(() => {
      const { email } = this.signedIn ?? {};
      if (email === undefined) throw new PaymentsFailure('signedOut');
      if (this.passwords.get(email) !== current) throw new PaymentsFailure('wrongCredentials');
      this.passwords.set(email, next);
    });
  }

  readSession(): Promise<Session | undefined> {
    return this.answer(() => this.signedIn);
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
      const dates = { createdAt: FAKE_DATE, updatedAt: FAKE_DATE };
      const state = { currency: 'EUR', status: 'CREATED', refundedInCents: 0, ...dates } as const;
      const payment = { id, payerId, amountInCents, redirectUrl, ...state };
      this.payments.set(idempotencyKey, payment);
      return payment;
    });
  }

  findPayment(paymentId: string): Promise<Payment> {
    this.paymentReads++;
    return this.answer(() => this.paymentEntry(paymentId)[1]);
  }

  listPayments(status: Status | undefined, after?: string): Promise<Page<Payment>> {
    const wanted = (payment: Payment) => status === undefined || payment.status === status;
    return this.answer(() => pageOf([...this.payments.values()].reverse().filter(wanted), after));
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
}
