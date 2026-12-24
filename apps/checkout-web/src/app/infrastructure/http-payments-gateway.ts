import { PaymentsApiError, type PaymentsClient, type User } from '@checkout-client/client';
import { type FailureKind, PaymentsFailure, type PaymentsGateway } from '../application/payments-gateway';
import type { Payer } from '../domain/payer';
import type { PayerDraft } from '../domain/payer-draft';

const KIND_OF_CODE: Readonly<Record<string, FailureKind>> = {
  VALIDATION_ERROR: 'refused',
  PROVIDER_REJECTED: 'refused',
  NOT_FOUND: 'notFound',
  IDEMPOTENCY_KEY_REUSED: 'keyReused',
  IDEMPOTENCY_REQUEST_IN_PROGRESS: 'busy',
  // even with a 201: the payer may exist, and only the same request again can tell
  UNREADABLE_ANSWER: 'unavailable',
};

/** Adapter: payments-api through checkout-client, whose calls are verified against the API by Pact. */
export class HttpPaymentsGateway implements PaymentsGateway {
  constructor(private readonly client: PaymentsClient) {}

  register(draft: PayerDraft, idempotencyKey: string): Promise<Payer> {
    return translated(this.client.createUser(draft, idempotencyKey));
  }

  find(payerId: string): Promise<Payer> {
    return translated(this.client.getUser(payerId));
  }
}

async function translated(call: Promise<User>): Promise<Payer> {
  try {
    return toPayer(await call);
  } catch (error) {
    throw toFailure(error);
  }
}

/** The Mangopay id stays out of the pages: they have no use for it. */
const toPayer = ({ id, firstName, lastName, email }: User): Payer => ({ id, firstName, lastName, email });

function toFailure(error: unknown): PaymentsFailure {
  if (!(error instanceof PaymentsApiError)) return new PaymentsFailure('unreachable');
  const kind = KIND_OF_CODE[error.code] ?? (error.status >= 500 ? 'unavailable' : 'refused');
  return new PaymentsFailure(kind, { reference: error.requestId, retryAfterSeconds: error.retryAfterSeconds });
}
