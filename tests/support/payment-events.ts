import { randomBytes, randomUUID } from 'node:crypto';
import type { RequestContext } from '@payments-api/application/dto/request-context';
import type { Payin } from '@payments-api/domain/payin/payin';
import { startPayin } from '@payments-api/domain/payin/payin';
import { Money, PayinId } from '@payments-api/domain/payin/value-objects';
import type { PayerId } from '@payments-api/domain/payer/value-objects';
import { type PaymentEvent, paymentEventFrom } from '@payments-api/domain/payment-event/payment-event';
import { newResourceId } from './events';

/** The nth notification of a resource (each one second later), as the domain sees it. */
export const anEvent = (resourceId = newResourceId(), n = 0): PaymentEvent =>
  paymentEventFrom(
    { eventType: 'PAYIN_NORMAL_SUCCEEDED', resourceId, unixDate: 1_765_980_000 + n },
    new Date('2026-12-18T10:00:00.123Z'),
  );

export const aContext = (): RequestContext => ({ requestId: randomUUID() });

/** A new pay-in of this payer, with its own ids. */
export function aPayin(payerId: PayerId, createdAt = new Date('2026-12-18T10:00:00.123Z')): Payin {
  const unique = randomBytes(6).toString('hex');
  return startPayin({
    id: PayinId.parse(`pay_${unique}`),
    payerId,
    providerPayinId: `payin_m_${unique}`,
    amount: Money.create(2500, 'EUR'),
    returnUrl: 'http://localhost:5173/payins/return',
    redirectUrl: `http://127.0.0.1:4010/secure-mode/payin_m_${unique}`,
    createdAt,
  });
}
