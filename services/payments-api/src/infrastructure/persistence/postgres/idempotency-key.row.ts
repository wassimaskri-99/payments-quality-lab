import type { IdempotencyRecord } from '../../idempotency/idempotency-records.js';

/** One row of app.idempotency_keys, as `pg` returns it (chk_idempotency_keys_state ties the fields together). */
export type IdempotencyKeyRow =
  | { readonly status: 'in_progress'; readonly request_fingerprint: string; readonly locked_until: Date }
  | { readonly status: 'completed'; readonly request_fingerprint: string; readonly response_body: unknown };

export const toIdempotencyRecord = (row: IdempotencyKeyRow): IdempotencyRecord =>
  row.status === 'completed'
    ? { status: 'completed', fingerprint: row.request_fingerprint, response: row.response_body }
    : { status: 'in_progress', fingerprint: row.request_fingerprint, lockedUntil: row.locked_until };
