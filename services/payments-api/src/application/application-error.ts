// Errors a use case can end with. No HTTP status here: the interface layer decides how to show them.
export type ApplicationErrorCode =
  | 'VALIDATION_ERROR'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'IDEMPOTENCY_REQUEST_IN_PROGRESS'
  | 'NOT_FOUND'
  | 'PAYER_NOT_FOUND'
  | 'UNAUTHENTICATED'
  | 'INVALID_CREDENTIALS'
  | 'FORBIDDEN'
  | 'EMAIL_ALREADY_USED'
  | 'TOO_MANY_ATTEMPTS'
  | 'PAYIN_NOT_REFUNDABLE'
  | 'REFUND_EXCEEDS_PAYIN'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_REJECTED'
  | 'PROVIDER_TIMEOUT'
  | 'EVENT_BUS_UNAVAILABLE'
  | 'STORAGE_UNAVAILABLE';

export class ApplicationError extends Error {
  constructor(
    readonly code: ApplicationErrorCode,
    message: string,
    readonly details: Readonly<Record<string, string | number>> = {},
  ) {
    super(message);
    this.name = 'ApplicationError';
  }
}
