import type { IdempotencyStore, IdempotentOutcome } from '../../application/ports/idempotency-store.js';
import type { Clock } from '../../application/ports/system.js';
import type { IdempotencyRecords, Reservation } from './idempotency-records.js';

export interface IdempotencyPolicy {
  /** How long a reservation protects a running call: longer than the slowest possible provider call. */
  readonly leaseMs: number;
  /** How long a result is replayed. */
  readonly ttlMs: number;
  /** How long a concurrent call waits for the first one before answering "in progress". */
  readonly waitMs: number;
}

/** T <-> JSON-compatible value kept in the records. */
export interface Codec<T> {
  encode(value: T): unknown;
  decode(raw: unknown): T;
}

export interface LeasedIdempotencyDeps<T> {
  readonly records: IdempotencyRecords;
  readonly codec: Codec<T>;
  readonly clock: Clock;
  readonly sleep: (ms: number) => Promise<void>;
  readonly policy: IdempotencyPolicy;
}

const FIRST_PAUSE_MS = 25;
const MAX_PAUSE_MS = 500;

/**
 * Idempotency with a lease, the same for every storage (docs/adr/0009-idempotency-lease.md):
 * reserve the key, run the work without holding any storage resource, then store the result.
 * A process that dies in between leaves a reservation that the next call takes over once the lease is over.
 */
export class LeasedIdempotencyStore<T> implements IdempotencyStore<T> {
  constructor(private readonly deps: LeasedIdempotencyDeps<T>) {}

  async run(key: string, fingerprint: string, work: () => Promise<T>): Promise<IdempotentOutcome<T>> {
    const deadline = this.nowMs() + this.deps.policy.waitMs;
    for (let pause = FIRST_PAUSE_MS; ; pause = Math.min(pause * 2, MAX_PAUSE_MS)) {
      const reservation = this.newReservation(key, fingerprint);
      if (await this.deps.records.reserve(reservation)) {
        const own = await this.perform(reservation, work);
        if (own) return { kind: 'first', value: own.result };
      }
      const outcome = await this.outcomeOfOther(key, fingerprint, deadline);
      if (outcome) return outcome;
      await this.deps.sleep(pause);
    }
  }

  purgeExpired(): Promise<number> {
    return this.deps.records.purgeExpired(this.deps.clock.now());
  }

  /** The result of our own work, or undefined when another call took the reservation over meanwhile. */
  private async perform(reservation: Reservation, work: () => Promise<T>): Promise<{ result: T } | undefined> {
    const result = await work().catch(async (error: unknown) => {
      // the failure of the work is what the caller must see: if the release fails too, the lease frees the key
      await this.deps.records.release(reservation).catch(() => undefined);
      throw error;
    });
    const stored = await this.deps.records.complete(reservation, this.deps.codec.encode(result));
    return stored ? { result } : undefined;
  }

  /** What the call holding the key tells us; undefined = nothing yet, try again. */
  private async outcomeOfOther(
    key: string,
    fingerprint: string,
    deadline: number,
  ): Promise<IdempotentOutcome<T> | undefined> {
    const record = await this.deps.records.find(key);
    if (record && record.fingerprint !== fingerprint) return { kind: 'conflict' };
    if (record?.status === 'completed') return { kind: 'replay', value: this.deps.codec.decode(record.response) };
    if (this.nowMs() < deadline) return undefined;
    const retryAfterMs = record ? Math.max(record.lockedUntil.getTime() - this.nowMs(), 0) : 0;
    return { kind: 'in_progress', retryAfterMs };
  }

  private newReservation(key: string, fingerprint: string): Reservation {
    const now = this.deps.clock.now();
    const { leaseMs, ttlMs } = this.deps.policy;
    return {
      key,
      fingerprint,
      now,
      lockedUntil: new Date(now.getTime() + leaseMs),
      expiresAt: new Date(now.getTime() + ttlMs),
    };
  }

  private nowMs = (): number => this.deps.clock.now().getTime();
}
