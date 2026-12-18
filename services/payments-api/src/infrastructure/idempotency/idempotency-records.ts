export interface Reservation {
  readonly key: string;
  readonly fingerprint: string;
  readonly now: Date;
  readonly lockedUntil: Date;
  readonly expiresAt: Date;
}

export type IdempotencyRecord =
  | { readonly status: 'in_progress'; readonly fingerprint: string; readonly lockedUntil: Date }
  | { readonly status: 'completed'; readonly fingerprint: string; readonly response: unknown };

/**
 * Storage behind LeasedIdempotencyStore. Every method is one atomic step: no connection is held between two.
 * `lockedUntil` identifies the holder of a reservation: a call that lost its lease can no longer write.
 */
export interface IdempotencyRecords {
  /** true = the key is ours: it was free, expired, or an abandoned reservation of the same request. */
  reserve(reservation: Reservation): Promise<boolean>;
  find(key: string): Promise<IdempotencyRecord | undefined>;
  /** Stores the response; false = the lease was lost, nothing written. */
  complete(reservation: Reservation, response: unknown): Promise<boolean>;
  /** Frees the key after a failure; does nothing when the lease was lost. */
  release(reservation: Reservation): Promise<void>;
  /** Deletes the expired keys and returns how many. */
  purgeExpired(now: Date): Promise<number>;
}
