import type { RequestContext } from '../../../application/dto/request-context.js';
import type {
  Outbox,
  OutboxBacklog,
  PendingEvents,
  RelayedBatch,
  RelayFailure,
} from '../../../application/ports/outbox.js';
import type { PaymentEvent } from '../../../domain/payment-event/payment-event.js';
import { failureReason } from '../../messaging/failure-reason.js';
import { type OutboxRow, toOutboxValues, toPendingEvent } from './outbox.row.js';
import type { PostgresDatabase } from './postgres-database.js';
import { purgeByBatches } from './purge.js';
import type { SqlSession } from './sql-session.js';

// One writer at a time per resource, until its commit: otherwise a newer event could be committed, and published,
// before an older one. The second argument separates these locks from any other use of advisory locks.
const LOCK_RESOURCE = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 8))'; // ADR 0008
const ADD = 'INSERT INTO app.outbox (aggregate_id, event_type, payload, headers) VALUES ($1, $2, $3, $4)';

// Only the oldest pending event of each resource: with SKIP LOCKED alone, a second relay could take (and
// publish) the next event of a resource while the first relay still holds the previous one.
// The least failed first: a message Kafka refuses cannot block the other resources.
const NEXT_BATCH = `
  SELECT o.id, o.payload, o.headers FROM app.outbox AS o
  WHERE o.published_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM app.outbox AS earlier
    WHERE earlier.aggregate_id = o.aggregate_id AND earlier.published_at IS NULL
      AND (earlier.created_at, earlier.id) < (o.created_at, o.id))
  ORDER BY o.attempts, o.created_at, o.id
  LIMIT $1
  FOR UPDATE OF o SKIP LOCKED`;
const MARK_PUBLISHED = 'UPDATE app.outbox SET published_at = clock_timestamp() WHERE id = ANY($1::uuid[])';
const COUNT_FAILURE = 'UPDATE app.outbox SET attempts = attempts + 1 WHERE id = $1';
const BACKLOG = `
  SELECT count(*)::int AS pending,
         coalesce(extract(epoch FROM clock_timestamp() - min(created_at)), 0)::float8 AS oldest_age_seconds
  FROM app.outbox WHERE published_at IS NULL`;
const PURGE_PUBLISHED = `
  DELETE FROM app.outbox WHERE id IN (SELECT id FROM app.outbox WHERE published_at < $1 LIMIT $2)`;
const PURGE_RECEIPTS = `
  DELETE FROM app.webhook_receipts
  WHERE event_key IN (SELECT event_key FROM app.webhook_receipts WHERE received_at < $1 LIMIT $2)`;

/** The writing side, inside the transaction of a unit of work. */
export class PostgresOutbox implements Outbox {
  constructor(private readonly tx: SqlSession) {}

  async add(event: PaymentEvent, ctx: RequestContext): Promise<void> {
    await this.tx.execute(LOCK_RESOURCE, [event.resourceId]);
    await this.tx.execute(ADD, toOutboxValues(event, ctx));
  }
}

/**
 * The relay side. The rows stay locked while they are published, in one transaction: if this process or its
 * connection dies, PostgreSQL frees them as "not published" and they are sent again (at least once).
 */
export class PostgresPendingEvents implements PendingEvents {
  constructor(private readonly db: PostgresDatabase) {}

  publishBatch(
    limit: number,
    publish: (event: PaymentEvent, ctx: RequestContext) => Promise<void>,
  ): Promise<RelayedBatch> {
    return this.db.transaction(async tx => {
      const rows = await tx.query<OutboxRow>(NEXT_BATCH, [limit]);
      const published: string[] = [];
      let failure: RelayFailure | undefined;
      for (const row of rows) {
        try {
          const { event, ctx } = toPendingEvent(row);
          await publish(event, ctx);
          published.push(row.id);
        } catch (error) {
          const { payload, headers } = row;
          failure = { reason: failureReason(error), eventId: payload.eventId, requestId: headers['x-request-id'] };
          await tx.execute(COUNT_FAILURE, [row.id]);
          break;
        }
      }
      if (published.length > 0) await tx.execute(MARK_PUBLISHED, [published]);
      return { published: published.length, ...(failure === undefined ? {} : { failure }) };
    });
  }

  async backlog(): Promise<OutboxBacklog> {
    const [row] = await this.db.query<{ pending: number; oldest_age_seconds: number }>(BACKLOG);
    return { pending: row?.pending ?? 0, oldestAgeSeconds: row?.oldest_age_seconds ?? 0 };
  }

  /** Deletes the receipts and the published events older than `before`; returns how many rows. */
  async purge(before: Date): Promise<number> {
    const events = await purgeByBatches(this.db, PURGE_PUBLISHED, before);
    return events + (await purgeByBatches(this.db, PURGE_RECEIPTS, before));
  }
}
