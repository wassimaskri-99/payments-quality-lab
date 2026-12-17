import { createHash } from 'node:crypto';

// In-memory idempotency store (a real service would use Redis or a DB table with a TTL).
// - same key + same body  -> the first result is replayed, the work runs once (even for concurrent calls)
// - same key + other body -> conflict, nothing runs
export interface Stored<T> {
  bodyHash: string;
  result: Promise<{ status: number; body: T }>;
}

export const KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

export const hashBody = (body: unknown) => createHash('sha256').update(JSON.stringify(body)).digest('hex');

export class IdempotencyStore<T> {
  private readonly entries = new Map<string, Stored<T>>();

  get(key: string) {
    return this.entries.get(key);
  }

  start(key: string, bodyHash: string, work: () => Promise<{ status: number; body: T }>) {
    const result = work();
    this.entries.set(key, { bodyHash, result });
    // A failed call must not stay cached: the client may retry with the same key
    result.catch(() => this.entries.delete(key));
    return result;
  }
}
