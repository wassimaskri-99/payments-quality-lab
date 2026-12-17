import { createHash } from 'node:crypto';

// In-memory idempotency store (a real service would use Redis or a DB table with a TTL).
//  - same key + same body  -> the first result is replayed; the work runs once, even for concurrent calls
//  - same key + other body -> conflict, nothing runs
//  - a failed attempt is forgotten, so the client can retry with the same key
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

export type IdempotencyResult<T> =
  | { readonly kind: 'first'; readonly value: T }
  | { readonly kind: 'replay'; readonly value: T }
  | { readonly kind: 'conflict' };

interface Entry<T> {
  readonly bodyHash: string;
  readonly result: Promise<T>;
}

export const hashBody = (body: unknown): string => createHash('sha256').update(JSON.stringify(body)).digest('hex');

export class IdempotencyStore<T> {
  private readonly entries = new Map<string, Entry<T>>();

  async run(key: string, body: unknown, work: () => Promise<T>): Promise<IdempotencyResult<T>> {
    const bodyHash = hashBody(body);
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.bodyHash !== bodyHash) return { kind: 'conflict' };
      return { kind: 'replay', value: await existing.result };
    }
    // set synchronously (no await before): a concurrent call with the same key sees this entry
    const result = work();
    this.entries.set(key, { bodyHash, result });
    result.catch(() => this.entries.delete(key));
    return { kind: 'first', value: await result };
  }
}
