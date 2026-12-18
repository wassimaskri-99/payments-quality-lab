import type { IdempotencyRecord, IdempotencyRecords, Reservation } from './idempotency-records.js';

type Entry = IdempotencyRecord & { readonly expiresAt: Date };

/** Records of one process (PERSISTENCE=memory): atomic because no method awaits. Bounded by the TTL purge. */
export class InMemoryIdempotencyRecords implements IdempotencyRecords {
  private readonly entries = new Map<string, Entry>();

  reserve(r: Reservation): Promise<boolean> {
    const existing = this.entries.get(r.key);
    if (existing && !isFree(existing, r)) return Promise.resolve(false);
    this.entries.set(r.key, {
      status: 'in_progress',
      fingerprint: r.fingerprint,
      lockedUntil: r.lockedUntil,
      expiresAt: r.expiresAt,
    });
    return Promise.resolve(true);
  }

  find(key: string): Promise<IdempotencyRecord | undefined> {
    return Promise.resolve(this.entries.get(key));
  }

  complete(r: Reservation, response: unknown): Promise<boolean> {
    if (!this.holds(r)) return Promise.resolve(false);
    this.entries.set(r.key, {
      status: 'completed',
      fingerprint: r.fingerprint,
      response,
      expiresAt: r.expiresAt,
    });
    return Promise.resolve(true);
  }

  release(r: Reservation): Promise<void> {
    if (this.holds(r)) this.entries.delete(r.key);
    return Promise.resolve();
  }

  purgeExpired(now: Date): Promise<number> {
    const expired = [...this.entries].filter(([, entry]) => entry.expiresAt <= now);
    for (const [key] of expired) this.entries.delete(key);
    return Promise.resolve(expired.length);
  }

  private holds(r: Reservation): boolean {
    const entry = this.entries.get(r.key);
    return entry?.status === 'in_progress' && entry.lockedUntil.getTime() === r.lockedUntil.getTime();
  }
}

const isFree = (entry: Entry, r: Reservation): boolean =>
  entry.expiresAt <= r.now ||
  (entry.status === 'in_progress' && entry.lockedUntil <= r.now && entry.fingerprint === r.fingerprint);
