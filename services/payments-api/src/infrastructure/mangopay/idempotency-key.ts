import { createHash } from 'node:crypto';

/**
 * The Idempotency-Key sent to Mangopay: a UUID derived from the operation, the client's key and the body.
 * Mangopay takes 16 to 36 letters, digits or dashes (we accept up to 64, with "_"), and answers 409 to a key seen in the
 * last 24 hours even when the body has changed. Same request -> same key, on every retry and after a restart;
 * corrected body -> another key (docs/adr/0012-mangopay-idempotency.md).
 */
export function providerIdempotencyKey(operation: string, clientKey: string, body: unknown): string {
  const hex = createHash('sha256')
    .update(JSON.stringify([operation, clientKey, body]))
    .digest('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
}
