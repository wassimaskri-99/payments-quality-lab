import { Pool, type PoolConfig } from 'pg';
import {
  EventRefused,
  type LedgerRepository,
  MAX_LISTED,
  type ProcessedEvent,
} from '../../../application/ports/ledger-repository.js';
import type { LedgerEntry } from '../../../domain/ledger.js';

export type LedgerDatabaseSettings = Required<Pick<PoolConfig, 'host' | 'port' | 'database' | 'user' | 'password'>> & {
  readonly timeoutMs: number;
};

interface ProcessedEventRow {
  readonly event_id: string;
  readonly type: string;
  readonly resource_id: string;
  readonly occurred_at: Date;
  readonly partition: number;
  readonly offset: string; // bigint
}

// One statement, so event and entry are written together or not at all. Nothing for a duplicate.
const RECORD = `
  WITH recorded AS (
    INSERT INTO app.processed_events (event_id, type, resource_id, occurred_at, partition, "offset")
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (event_id) DO NOTHING
    RETURNING event_id
  ), entry AS (
    INSERT INTO app.ledger_entries (event_id, payin_id, amount_cents, currency, direction)
    SELECT event_id, $7, $8, $9, $10 FROM recorded WHERE $7::text IS NOT NULL
  )
  SELECT event_id FROM recorded`;
const LIST = `
  SELECT event_id, type, resource_id, occurred_at, partition, "offset" FROM (
    SELECT * FROM app.processed_events WHERE $1::text IS NULL OR resource_id = $1
    ORDER BY processed_at DESC LIMIT ${MAX_LISTED}
  ) AS latest ORDER BY processed_at`;

// SQLSTATE classes that no retry can fix: 22 data exception, 23 constraint violation
const PERMANENT = /^(22|23)/;

/** Name of the violated constraint: never the refused values. */
const constraintOf = (error: unknown): string =>
  error instanceof Error && 'constraint' in error && typeof error.constraint === 'string'
    ? `, ${error.constraint}`
    : '';

/** The original error is dropped: its detail can contain the values of the row. */
function ledgerError(error: unknown): Error {
  const code = error instanceof Error && 'code' in error ? String(error.code) : 'no code';
  return PERMANENT.test(code)
    ? new EventRefused(`SQLSTATE ${code}${constraintOf(error)}`)
    : new Error(`ledger storage unavailable (${code})`);
}

const toProcessedEvent = (row: ProcessedEventRow): ProcessedEvent => ({
  eventId: row.event_id,
  type: row.type,
  resourceId: row.resource_id,
  occurredAt: row.occurred_at,
  partition: row.partition,
  offset: row.offset,
});

export class PostgresLedgerRepository implements LedgerRepository {
  private readonly pool: Pool;

  constructor({ timeoutMs, ...connection }: LedgerDatabaseSettings, onConnectionLost: (reason: string) => void) {
    this.pool = new Pool({
      ...connection,
      max: 5, // one message at a time, and the read-only view
      connectionTimeoutMillis: timeoutMs,
      statement_timeout: timeoutMs,
      query_timeout: timeoutMs + 250, // the server is silent
      application_name: 'ledger-worker',
    });
    // without a listener, a connection lost while idle would crash the process
    this.pool.on('error', error => onConnectionLost(ledgerError(error).message));
  }

  async record(event: ProcessedEvent, entry: LedgerEntry | undefined): Promise<'recorded' | 'duplicate'> {
    const rows = await this.query<{ event_id: string }>(RECORD, [
      ...[event.eventId, event.type, event.resourceId, event.occurredAt, event.partition, event.offset],
      ...[entry?.payinId, entry?.amountCents, entry?.currency, entry?.direction],
    ]);
    return rows.length === 1 ? 'recorded' : 'duplicate';
  }

  async list(resourceId?: string): Promise<readonly ProcessedEvent[]> {
    return (await this.query<ProcessedEventRow>(LIST, [resourceId])).map(toProcessedEvent);
  }

  close(): Promise<void> {
    return this.pool.end();
  }

  private async query<R extends object>(sql: string, values: unknown[]): Promise<R[]> {
    try {
      return (await this.pool.query(sql, values)).rows as R[];
    } catch (error) {
      throw ledgerError(error);
    }
  }
}
