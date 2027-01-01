import type { RequestContext } from '@payments-api/application/dto/request-context';
import { type Codec, LeasedIdempotencyStore } from '@payments-api/infrastructure/idempotency/leased-idempotency-store';
import { InMemoryIdempotencyRecords } from '@payments-api/infrastructure/idempotency/in-memory-idempotency-records';
import { payerResponseCodec } from '@payments-api/infrastructure/idempotency/payer-response.codec';
import type { PasswordHasher } from '@payments-api/application/ports/password-hasher';
import type { PaymentEventPublisher } from '@payments-api/application/ports/event-publisher';
import type {
  CounterName,
  GaugeName,
  HistogramName,
  MetricLabels,
  Metrics,
} from '@payments-api/application/ports/metrics';
import type { PendingEvents, RelayedBatch } from '@payments-api/application/ports/outbox';
import {
  type CardPayinRequest,
  type PayinProvider,
  type PaymentProvider,
  ProviderFailure,
} from '@payments-api/application/ports/payment-provider';
import type { PayinRefundRequest, RefundProvider, RefundQuery } from '@payments-api/application/ports/refund-provider';
import type { Clock, IdGenerator } from '@payments-api/application/ports/system';
import type { PayerIdentity } from '@payments-api/domain/payer/payer';
import { AccountId, type Password } from '@payments-api/domain/account/value-objects';
import { PayerId } from '@payments-api/domain/payer/value-objects';
import type { PayinOutcome } from '@payments-api/domain/payin/payin';
import { PayinId } from '@payments-api/domain/payin/value-objects';
import {
  type ProviderRefund,
  type RefundAtProvider,
  RefundId,
  type RefundResult,
} from '@payments-api/domain/refund/refund';
import type { PaymentEvent } from '@payments-api/domain/payment-event/payment-event';
import { DirectOutbox } from '@payments-api/infrastructure/messaging/direct-outbox';
import { InMemoryPayerRepository } from '@payments-api/infrastructure/persistence/in-memory-payer-repository';
import { InMemoryAccounts } from '@payments-api/infrastructure/persistence/in-memory/in-memory-accounts';
import { InMemoryLoginAttempts } from '@payments-api/infrastructure/persistence/in-memory/in-memory-login-attempts';
import { InMemoryDashboardFigures } from '@payments-api/infrastructure/persistence/in-memory/in-memory-dashboard-figures';
import type { PayinTable } from '@payments-api/infrastructure/persistence/in-memory/in-memory-payin-repository';
import { InMemoryRefunds } from '@payments-api/infrastructure/persistence/in-memory/in-memory-refunds';
import { InMemorySessions } from '@payments-api/infrastructure/persistence/in-memory/in-memory-sessions';
import { InMemoryReceipts } from '@payments-api/infrastructure/persistence/in-memory/in-memory-receipts';
import { InMemoryUnitOfWork } from '@payments-api/infrastructure/persistence/in-memory/in-memory-unit-of-work';

// Hand-written test doubles for the ports: use cases are tested without HTTP, Mangopay or Kafka.
export const fixedClock = (iso = '2026-12-17T15:00:00.000Z'): Clock => ({ now: () => new Date(iso) });

/** The real idempotency algorithm on in-memory records; waiting only yields to the other promises. */
export const inMemoryIdempotency = () => inMemoryIdempotencyFor(payerResponseCodec);

export const inMemoryIdempotencyFor = <T>(codec: Codec<T>) =>
  new LeasedIdempotencyStore<T>({
    records: new InMemoryIdempotencyRecords(),
    codec,
    clock: fixedClock(),
    sleep: () => new Promise(resolve => setImmediate(resolve)),
    policy: { leaseMs: 30_000, ttlMs: 86_400_000, waitMs: 5_000 },
  });

/**
 * The same algorithm in a process that dies once its first work is stored, before the key is completed; `endLease` lets the
 * next identical request take the key over.
 */
export function interruptedIdempotencyFor<T>(codec: Codec<T>) {
  const records = new InMemoryIdempotencyRecords();
  const complete = records.complete.bind(records);
  records.complete = () => {
    records.complete = complete;
    return Promise.reject(new Error('process killed'));
  };
  const policy = { leaseMs: 30_000, ttlMs: 86_400_000, waitMs: 0 };
  let ms = fixedClock().now().getTime();
  const store = new LeasedIdempotencyStore<T>({
    records,
    codec,
    clock: { now: () => new Date(ms) },
    sleep: () => Promise.resolve(),
    policy,
  });
  return { store, endLease: () => void (ms += policy.leaseMs) };
}

export const sequentialIds = (): IdGenerator => {
  let n = 0;
  const next = () => String(++n).padStart(12, '0');
  return {
    newPayerId: () => PayerId.parse(`usr_${next()}`),
    newPayinId: () => PayinId.parse(`pay_${next()}`),
    newAccountId: () => AccountId.parse(`acc_${next()}`),
    newRefundId: () => RefundId.parse(`ref_${next()}`),
  };
};

/** A request context with a fixed, recognisable id. */
export const context = (requestId = '0b4e6b8e-3c1f-4d2a-9f7e-5a6b7c8d9e0f'): RequestContext => ({ requestId });

export class FakeProvider implements PaymentProvider {
  readonly calls: { identity: PayerIdentity; key: string; requestId: string }[] = [];
  failWith: ProviderFailure | undefined;
  delayMs = 0;

  async createPayer(identity: PayerIdentity, key: string, ctx: RequestContext) {
    const providerUserId = `user_m_${this.calls.push({ identity, key, requestId: ctx.requestId })}`;
    if (this.delayMs) await new Promise(r => setTimeout(r, this.delayMs));
    if (this.failWith) throw this.failWith;
    return { providerUserId };
  }
}

/** Mangopay for the pay-ins: the test decides how each one ends. */
export class FakePayinProvider implements PayinProvider {
  readonly created: { request: CardPayinRequest; key: string; requestId: string }[] = [];
  readonly read: string[] = [];
  outcome: PayinOutcome | undefined;
  failWith: ProviderFailure | undefined;

  createCardPayin(request: CardPayinRequest, key: string, ctx: RequestContext) {
    if (this.failWith) return Promise.reject(this.failWith);
    this.created.push({ request, key, requestId: ctx.requestId });
    const providerPayinId = `payin_m_${this.created.length}`;
    return Promise.resolve({ providerPayinId, redirectUrl: `https://pay.example.com/${providerPayinId}` });
  }

  readPayinOutcome(providerPayinId: string) {
    this.read.push(providerPayinId);
    return this.failWith ? Promise.reject(this.failWith) : Promise.resolve(this.outcome);
  }
}

export const failure = (kind: ProviderFailure['kind'], attempts = 3) =>
  new ProviderFailure(kind, `provider ${kind}`, attempts);

export class FakePublisher implements PaymentEventPublisher {
  readonly sent: PaymentEvent[] = [];
  readonly requestIds: string[] = [];
  failures = 0;
  private held: (() => Promise<void>) | undefined;

  /** The next publication waits: `started` tells when it arrives, `refuse` makes it fail. */
  holdNext(): { readonly started: Promise<void>; readonly refuse: () => void } {
    let refuse!: () => void;
    let arrived!: () => void;
    const started = new Promise<void>(resolve => (arrived = resolve));
    const answer = new Promise<void>((_, reject) => (refuse = () => reject(new Error('broker down'))));
    this.held = () => {
      arrived();
      return answer;
    };
    return { started, refuse };
  }

  publish(event: PaymentEvent, ctx: RequestContext): Promise<void> {
    const { held } = this;
    this.held = undefined;
    if (held) return held();
    if (this.failures > 0) {
      this.failures--;
      return Promise.reject(new Error('broker down'));
    }
    this.sent.push(event);
    this.requestIds.push(ctx.requestId);
    return Promise.resolve();
  }
}

/** Events waiting in an outbox, published in order until one is refused (the real one: PostgresPendingEvents). */
export class FakePendingEvents implements PendingEvents {
  constructor(private readonly events: PaymentEvent[]) {}

  async publishBatch(limit: number, publish: PaymentEventPublisher['publish']): Promise<RelayedBatch> {
    let published = 0;
    for (const event of this.events.slice(0, limit)) {
      try {
        await publish(event, context());
      } catch (error) {
        const { requestId } = context();
        return { published, failure: { reason: (error as Error).message, eventId: event.eventId, requestId } };
      }
      this.events.shift();
      published++;
    }
    return { published };
  }

  backlog(): Promise<{ pending: number; oldestAgeSeconds: number }> {
    return Promise.resolve({ pending: this.events.length, oldestAgeSeconds: 0 });
  }
}

/** Fake of the Metrics port: keeps every recorded value, in order. */
export class RecordingMetrics implements Metrics {
  readonly recorded: { name: string; value: number; labels: object }[] = [];

  increment<N extends CounterName>(name: N, labels: MetricLabels[N]): void {
    this.recorded.push({ name, value: 1, labels });
  }

  observe<N extends HistogramName>(name: N, value: number, labels: MetricLabels[N]): void {
    this.recorded.push({ name, value, labels });
  }

  set<N extends GaugeName>(name: N, value: number, labels: MetricLabels[N]): void {
    this.recorded.push({ name, value, labels });
  }
}

/** The stores of one API in memory, all of them empty. */
export function inMemoryStores(publisher: PaymentEventPublisher = new FakePublisher()) {
  const payers = new InMemoryPayerRepository();
  const accounts = new InMemoryAccounts(payers);
  const sessions = new InMemorySessions(accounts);
  const payins: PayinTable = new Map();
  const refunds = new InMemoryRefunds();
  const receipts = new InMemoryReceipts();
  const outbox = new DirectOutbox(publisher);
  return {
    payers,
    accounts,
    sessions,
    attempts: new InMemoryLoginAttempts(),
    receipts,
    figures: new InMemoryDashboardFigures(payins, refunds, receipts),
    unitOfWork: new InMemoryUnitOfWork({ outbox, receipts, payins, payers, accounts, sessions, refunds }),
  };
}

/** Tells how many times a password was hashed or compared: the real one costs 164 ms each time. */
export class FakePasswordHasher implements PasswordHasher {
  hashed = 0;
  verified = 0;
  /** What happens while a password is compared. */
  onVerify: (() => Promise<void>) | undefined;
  failWith: Error | undefined;

  hash(password: Password): Promise<string> {
    if (this.failWith) return Promise.reject(this.failWith);
    this.hashed++;
    return Promise.resolve(`hashed(${password})`);
  }

  async verify(password: Password, hash: string | undefined, onTurn: () => Promise<void>): Promise<boolean> {
    if (this.failWith) throw this.failWith;
    await onTurn();
    this.verified++;
    await this.onVerify?.();
    return hash === `hashed(${password})`;
  }
}

/** Mangopay for the refunds, with its memory of the keys: the same refund id never makes a second refund. */
export class FakeRefundProvider implements RefundProvider {
  readonly asked: PayinRefundRequest[] = [];
  /** Refunds that exist at Mangopay, by our id. */
  readonly made = new Map<string, ProviderRefund>();
  result: RefundResult | undefined = { status: 'SUCCEEDED' };
  /** Mangopay does nothing and answers this. */
  refuseWith: ProviderFailure | undefined;
  /** Mangopay does the refund, but its answer is lost. */
  loseAnswerWith: ProviderFailure | undefined;
  readonly read: string[] = [];
  /** What Mangopay shows of a refund, by its id; its result is always `result`. */
  readonly shown = new Map<string, RefundAtProvider>();
  /** What happens before Mangopay answers. */
  onAsk: (() => Promise<void>) | undefined;

  async refundPayin(request: PayinRefundRequest): Promise<ProviderRefund> {
    this.asked.push(request);
    await this.onAsk?.();
    if (this.refuseWith) throw this.refuseWith;
    const { refundId } = request;
    const refund = this.made.get(refundId) ?? {
      providerRefundId: `refund_m_${this.made.size + 1}`,
      ...(this.result ? { result: this.result } : {}),
    };
    this.made.set(refundId, refund);
    const { providerPayinId, amount } = request;
    this.shown.set(refund.providerRefundId, { ...refund, providerPayinId, amount, madeFor: refundId });
    if (this.loseAnswerWith) throw this.loseAnswerWith;
    return refund;
  }

  /** What `refundPayin` made, with the result of now. */
  async readRefund({ providerRefundId }: RefundQuery): Promise<RefundResult | undefined> {
    this.read.push(providerRefundId);
    await this.onAsk?.();
    if (this.refuseWith) throw this.refuseWith;
    return this.result;
  }

  async findRefund(providerRefundId: string): Promise<RefundAtProvider> {
    this.read.push(providerRefundId);
    await this.onAsk?.();
    if (this.refuseWith) throw this.refuseWith;
    const shown = this.shown.get(providerRefundId);
    if (!shown) throw new ProviderFailure('REJECTED', 'Provider rejected the request (404)', 1, 404);
    const { providerPayinId, amount, madeFor } = shown;
    return {
      ...{ providerRefundId, providerPayinId, amount },
      ...(madeFor ? { madeFor } : {}),
      ...(this.result ? { result: this.result } : {}),
    };
  }
}

/** For the tests about pay-ins only. */
export const noRefundNotifications = {
  execute: () => Promise.reject(new Error('no notification about a refund is expected here')),
};
