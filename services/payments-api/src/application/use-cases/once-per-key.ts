import { createHash } from 'node:crypto';
import { ApplicationError } from '../application-error.js';
import type { IdempotencyStore } from '../ports/idempotency-store.js';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,64}$/;

export function requireKey(key: string | undefined): string {
  if (key && IDEMPOTENCY_KEY.test(key)) return key;
  throw new ApplicationError(
    'IDEMPOTENCY_KEY_REQUIRED',
    'Header Idempotency-Key is required (16-64 chars: letters, digits, - or _)',
  );
}

export const keyReused = () =>
  new ApplicationError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different body');

/**
 * Runs a creation once for each Idempotency-Key. `content` identifies the request: same content -> same fingerprint.
 * Two operations never share a content, so a key used for a payer is refused for a pay-in or an account.
 */
export async function oncePerKey<T>(
  store: IdempotencyStore<T>,
  key: string,
  content: readonly (string | number)[],
  work: () => Promise<T>,
): Promise<{ readonly value: T; readonly replayed: boolean }> {
  const fingerprint = createHash('sha256').update(JSON.stringify(content)).digest('hex');
  const outcome = await store.run(key, fingerprint, work);
  if (outcome.kind === 'conflict') throw keyReused();
  if (outcome.kind === 'in_progress') {
    throw new ApplicationError(
      'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      'The first request with this Idempotency-Key is still running, retry later',
      { retryAfterSeconds: Math.max(1, Math.ceil(outcome.retryAfterMs / 1000)) },
    );
  }
  return { value: outcome.value, replayed: outcome.kind === 'replay' };
}
