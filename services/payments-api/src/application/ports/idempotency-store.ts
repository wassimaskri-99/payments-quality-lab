export type IdempotentOutcome<T> =
  | { readonly kind: 'first'; readonly value: T }
  | { readonly kind: 'replay'; readonly value: T }
  | { readonly kind: 'conflict' };

/**
 * Runs `work` at most once per key. Same key + same fingerprint = replay of the first result;
 * same key + other fingerprint = conflict. A failed `work` is forgotten (the caller may retry).
 */
export interface IdempotencyStore<T> {
  run(key: string, fingerprint: string, work: () => Promise<T>): Promise<IdempotentOutcome<T>>;
}
