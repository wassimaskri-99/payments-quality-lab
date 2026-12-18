import type { IdempotencyRecord, IdempotencyRecords, Reservation } from '../../idempotency/idempotency-records.js';
import { type IdempotencyKeyRow, toIdempotencyRecord } from './idempotency-key.row.js';
import type { PostgresDatabase } from './postgres-database.js';

// One statement, so two concurrent calls can never both get the key: PostgreSQL locks the row for the second
// one, which then sees the reservation of the first. An existing row is only replaced when it has expired, or
// when it is the abandoned reservation of the same request.
const RESERVE = `
  INSERT INTO app.idempotency_keys AS k
    (key, request_fingerprint, status, locked_until, expires_at, created_at)
  VALUES ($1, $2, 'in_progress', $3, $4, $5)
  ON CONFLICT (key) DO UPDATE SET
    request_fingerprint = EXCLUDED.request_fingerprint, status = 'in_progress',
    response_status = NULL, response_body = NULL,
    locked_until = EXCLUDED.locked_until, expires_at = EXCLUDED.expires_at, created_at = EXCLUDED.created_at
  WHERE k.expires_at <= $5
     OR (k.status = 'in_progress' AND k.locked_until <= $5 AND k.request_fingerprint = $2)`;
const FIND = `
  SELECT status, request_fingerprint, response_body, locked_until FROM app.idempotency_keys WHERE key = $1`;
const HELD = `key = $1 AND status = 'in_progress' AND locked_until = $2`;
const COMPLETE = `
  UPDATE app.idempotency_keys
  SET status = 'completed', response_status = $3, response_body = $4, locked_until = NULL
  WHERE ${HELD}`;
const RELEASE = `DELETE FROM app.idempotency_keys WHERE ${HELD}`;
// by batches: after a long stop, one big DELETE could hit the statement timeout at every attempt
const PURGE_BATCH = 1000;
const PURGE = `
  DELETE FROM app.idempotency_keys WHERE key IN
    (SELECT key FROM app.idempotency_keys WHERE expires_at <= $1 LIMIT ${PURGE_BATCH}) AND expires_at <= $1`;

export class PostgresIdempotencyRecords implements IdempotencyRecords {
  constructor(
    private readonly db: PostgresDatabase,
    /** HTTP status of the stored response, kept for support and audits. */
    private readonly responseStatus: number,
  ) {}

  async reserve(r: Reservation): Promise<boolean> {
    return (await this.db.execute(RESERVE, [r.key, r.fingerprint, r.lockedUntil, r.expiresAt, r.now])) === 1;
  }

  async find(key: string): Promise<IdempotencyRecord | undefined> {
    const [row] = await this.db.query<IdempotencyKeyRow>(FIND, [key]);
    return row && toIdempotencyRecord(row);
  }

  async complete(r: Reservation, response: unknown): Promise<boolean> {
    const values = [r.key, r.lockedUntil, this.responseStatus, JSON.stringify(response)];
    return (await this.db.execute(COMPLETE, values)) === 1;
  }

  async release(r: Reservation): Promise<void> {
    await this.db.execute(RELEASE, [r.key, r.lockedUntil]);
  }

  async purgeExpired(now: Date): Promise<number> {
    let total = 0;
    for (let deleted = PURGE_BATCH; deleted === PURGE_BATCH; total += deleted) {
      deleted = await this.db.execute(PURGE, [now]);
    }
    return total;
  }
}
