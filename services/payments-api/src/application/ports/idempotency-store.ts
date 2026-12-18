export type IdempotentOutcome<T> =
  | { readonly kind: 'first'; readonly value: T }
  | { readonly kind: 'replay'; readonly value: T }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'in_progress'; readonly retryAfterMs: number };

/**
 * Runs `work` at most once at a time per key, and keeps its result. Same key + same fingerprint = replay of
 * the first result; same key + other fingerprint = conflict, also while the first call is still running.
 * A concurrent call waits for the first one, for a bounded time: after that, `in_progress`.
 * A failed `work` is forgotten (the caller may retry with the same key).
 */
export interface IdempotencyStore<T> {
  run(key: string, fingerprint: string, work: () => Promise<T>): Promise<IdempotentOutcome<T>>;
}
