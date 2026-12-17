import type { IdempotencyStore, IdempotentOutcome } from '../../application/ports/idempotency-store.js';

interface Entry<T> {
  readonly fingerprint: string;
  readonly result: Promise<T>;
}

/** In-memory implementation (production: Redis SET NX + TTL). */
export class InMemoryIdempotencyStore<T> implements IdempotencyStore<T> {
  private readonly entries = new Map<string, Entry<T>>();

  async run(key: string, fingerprint: string, work: () => Promise<T>): Promise<IdempotentOutcome<T>> {
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) return { kind: 'conflict' };
      return { kind: 'replay', value: await existing.result };
    }
    // registered synchronously (no await before): a concurrent call with the same key finds it
    const result = work();
    this.entries.set(key, { fingerprint, result });
    result.catch(() => this.entries.delete(key));
    return { kind: 'first', value: await result };
  }
}
