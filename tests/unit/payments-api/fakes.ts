import type { PaymentEventPublisher } from '../../../services/payments-api/src/application/ports/event-publisher';
import {
  type PaymentProvider,
  ProviderFailure,
} from '../../../services/payments-api/src/application/ports/payment-provider';
import type { Clock, IdGenerator } from '../../../services/payments-api/src/application/ports/system';
import type { PayerIdentity } from '../../../services/payments-api/src/domain/payer/payer';
import { PayerId } from '../../../services/payments-api/src/domain/payer/value-objects';
import type { PaymentEvent } from '../../../services/payments-api/src/domain/payment-event/payment-event';

// Hand-written test doubles for the ports: use cases are tested without HTTP, Mangopay or Kafka.
export const fixedClock = (iso = '2026-12-17T15:00:00.000Z'): Clock => ({ now: () => new Date(iso) });

export const sequentialIds = (): IdGenerator => {
  let n = 0;
  return { newPayerId: () => PayerId.parse(`usr_${String(++n).padStart(12, '0')}`) };
};

export class FakeProvider implements PaymentProvider {
  readonly calls: { identity: PayerIdentity; key: string }[] = [];
  failWith: ProviderFailure | undefined;
  delayMs = 0;

  async createPayer(identity: PayerIdentity, key: string) {
    this.calls.push({ identity, key });
    if (this.delayMs) await new Promise(r => setTimeout(r, this.delayMs));
    if (this.failWith) throw this.failWith;
    return { providerUserId: `user_m_${this.calls.length}` };
  }
}

export const failure = (kind: ProviderFailure['kind'], attempts = 3) =>
  new ProviderFailure(kind, `provider ${kind}`, attempts);

export class FakePublisher implements PaymentEventPublisher {
  readonly sent: PaymentEvent[] = [];
  failures = 0;

  publish(event: PaymentEvent): Promise<void> {
    if (this.failures > 0) {
      this.failures--;
      return Promise.reject(new Error('broker down'));
    }
    this.sent.push(event);
    return Promise.resolve();
  }
}
