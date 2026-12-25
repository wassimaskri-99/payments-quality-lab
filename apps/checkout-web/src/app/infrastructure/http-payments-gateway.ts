import { type Payin, PaymentsApiError, type PaymentsClient, type User } from '@checkout-client/client';
import {
  type FailureKind,
  type PaymentOrder,
  PaymentsFailure,
  type PaymentsGateway,
} from '../application/payments-gateway';
import type { Payer } from '../domain/payer';
import type { PayerDraft } from '../domain/payer-draft';
import type { Payment } from '../domain/payment';

const KIND_OF_CODE: Readonly<Record<string, FailureKind>> = {
  VALIDATION_ERROR: 'refused',
  PROVIDER_REJECTED: 'refused',
  NOT_FOUND: 'notFound',
  PAYER_NOT_FOUND: 'notFound',
  IDEMPOTENCY_KEY_REUSED: 'keyReused',
  IDEMPOTENCY_REQUEST_IN_PROGRESS: 'busy',
  // even with a 201: the payer may exist, and only the same request again can tell
  UNREADABLE_ANSWER: 'unavailable',
};

/** Adapter: payments-api through checkout-client, whose calls are verified against the API by Pact. */
export class HttpPaymentsGateway implements PaymentsGateway {
  constructor(private readonly client: PaymentsClient) {}

  register(draft: PayerDraft, idempotencyKey: string): Promise<Payer> {
    return translated(this.client.createUser(draft, idempotencyKey), toPayer);
  }

  find(payerId: string): Promise<Payer> {
    return translated(this.client.getUser(payerId), toPayer);
  }

  startPayment({ payerId, amountInCents, returnUrl }: PaymentOrder, idempotencyKey: string): Promise<Payment> {
    const amount = { value: amountInCents, currency: 'EUR' } as const;
    return translated(this.client.createPayin({ payerId, amount, returnUrl }, idempotencyKey), toPayment);
  }

  findPayment(paymentId: string): Promise<Payment> {
    return translated(this.client.getPayin(paymentId), toPayment);
  }
}

async function translated<A, T>(call: Promise<A>, toDomain: (answer: A) => T): Promise<T> {
  try {
    return toDomain(await call);
  } catch (error) {
    throw toFailure(error);
  }
}

/** The Mangopay id stays out of the pages: they have no use for it. */
const toPayer = ({ id, firstName, lastName, email }: User): Payer => ({ id, firstName, lastName, email });

const toPayment = ({ id, payerId, amount, status, failureCode, redirectUrl }: Payin): Payment => ({
  id,
  payerId,
  amountInCents: amount.value,
  currency: amount.currency,
  status,
  failureCode,
  redirectUrl,
});

function toFailure(error: unknown): PaymentsFailure {
  if (!(error instanceof PaymentsApiError)) return new PaymentsFailure('unreachable');
  const kind = KIND_OF_CODE[error.code] ?? (error.status >= 500 ? 'unavailable' : 'refused');
  return new PaymentsFailure(kind, { reference: error.requestId, retryAfterSeconds: error.retryAfterSeconds });
}
