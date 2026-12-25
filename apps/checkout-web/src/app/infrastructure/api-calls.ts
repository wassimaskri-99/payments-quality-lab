import { type Money, type Page as ApiPage, type Payin, PaymentsApiError, type User } from '@checkout-client/client';
import { type FailureKind, PaymentsFailure } from '../application/payments-gateway';
import type { Page } from '../domain/page';

import type { Payer } from '../domain/payer';
import type { Payment } from '../domain/payment';

const KIND_OF_CODE: Readonly<Record<string, FailureKind>> = {
  VALIDATION_ERROR: 'refused',
  PROVIDER_REJECTED: 'refused',
  NOT_FOUND: 'notFound',
  PAYER_NOT_FOUND: 'notFound',
  IDEMPOTENCY_KEY_REUSED: 'keyReused',
  IDEMPOTENCY_REQUEST_IN_PROGRESS: 'busy',
  UNAUTHENTICATED: 'signedOut',
  FORBIDDEN: 'forbidden',
  INVALID_CREDENTIALS: 'wrongCredentials',
  EMAIL_ALREADY_USED: 'emailTaken',
  TOO_MANY_ATTEMPTS: 'tooManyAttempts',
  PAYIN_NOT_REFUNDABLE: 'notRefundable',
  REFUND_EXCEEDS_PAYIN: 'aboveLeft',
  // even with a 201: the payer may exist, and only the same request again can tell
  UNREADABLE_ANSWER: 'unavailable',
};

/** Every call of the adapters goes through here: errors get the words of the application, and a session over is told. */
export class ApiCalls {
  constructor(private readonly onSessionOver: () => void = () => undefined) {}

  async run<A, T>(call: Promise<A>, toDomain: (answer: A) => T): Promise<T> {
    try {
      return toDomain(await call);
    } catch (error) {
      const failure = toFailure(error);
      if (failure.kind === 'signedOut') this.onSessionOver();
      throw failure;
    }
  }
}

function toFailure(error: unknown): PaymentsFailure {
  if (error instanceof PaymentsFailure) return error;
  if (!(error instanceof PaymentsApiError)) return new PaymentsFailure('unreachable');
  const kind = KIND_OF_CODE[error.code] ?? (error.status >= 500 ? 'unavailable' : 'refused');
  return new PaymentsFailure(kind, { reference: error.requestId, retryAfterSeconds: error.retryAfterSeconds });
}

/** The Mangopay id stays out of the pages: they have no use for it. */
export const toPayer = ({ id, firstName, lastName, email, createdAt }: User): Payer => ({
  id,
  firstName,
  lastName,
  email,
  createdAt,
});

export const toPayment = (payin: Payin): Payment => ({
  id: payin.id,
  payerId: payin.payerId,
  ...toAmount(payin.amount),
  status: payin.status,
  failureCode: payin.failureCode,
  redirectUrl: payin.redirectUrl,
  refundedInCents: payin.refundedAmount?.value ?? 0,
  createdAt: payin.createdAt,
  updatedAt: payin.updatedAt,
});

export const toAmount = ({ value, currency }: Money): Pick<Payment, 'amountInCents' | 'currency'> => ({
  amountInCents: value,
  currency,
});

export const toPage =
  <A, T>(toItem: (item: A) => T) =>
  ({ items, nextCursor }: ApiPage<A>): Page<T> => ({ items: items.map(toItem), next: nextCursor });
