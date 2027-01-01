import { Pool, type PoolConfig } from 'pg';
import {
  alreadyBooked,
  EventRefused,
  type LedgerRepository,
  type LedgerTotal,
  MAX_LISTED,
  type ProcessedEvent,
  type RecordedEvent,
  type RecordOutcome,
} from '../../../application/ports/ledger-repository.js';
import {
  type AccountBalance,
  type AccountSums,
  balanceOf,
  type LedgerEntry,
  postingsOf,
} from '../../../domain/ledger.js';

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
  readonly amount_cents: string | null; // bigint, at most 1 000 000
  readonly currency: string | null;
  readonly direction: LedgerEntry['direction'] | null;
}

// One statement, so event, entry and postings are written together or not at all. Nothing for a duplicate. A second credit of the
// same pay-in, or debit of the same refund, is skipped by the indexes uq_ledger_entries_payin_credit and _refund_debit, also
// between two workers; an entry that is skipped has no posting. At the commit, chk_ledger_entries_balanced refuses an entry whose
// postings are missing or not balanced.
const RECORD = `
  WITH recorded AS (
    INSERT INTO app.processed_events (event_id, type, resource_id, occurred_at, partition, "offset")
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (event_id) DO NOTHING
    RETURNING event_id
  ), entry AS (
    INSERT INTO app.ledger_entries (event_id, payin_id, amount_cents, currency, direction, refund_id)
    SELECT event_id, $7, $8, $9, $10, $11 FROM recorded WHERE $7::text IS NOT NULL
    ON CONFLICT DO NOTHING
    RETURNING id
  ), postings AS (
    INSERT INTO app.ledger_postings (entry_id, account, direction, amount_cents, currency)
    SELECT entry.id, posting.* FROM entry, unnest($12::text[], $13::text[], $14::bigint[], $15::text[]) AS posting
  )
  SELECT (SELECT count(*)::int FROM recorded) AS events, (SELECT count(*)::int FROM entry) AS entries`;
const LIST = `
  SELECT event_id, type, resource_id, occurred_at, partition, "offset", amount_cents, currency, direction FROM (
    SELECT * FROM app.processed_events WHERE $1::text IS NULL OR resource_id = $1
    ORDER BY processed_at DESC LIMIT ${MAX_LISTED}
  ) AS latest LEFT JOIN app.ledger_entries USING (event_id) ORDER BY processed_at`;

const TOTALS = `
  SELECT currency, coalesce(sum(amount_cents) FILTER (WHERE direction = 'credit'), 0)::float8 AS credits,
         coalesce(sum(amount_cents) FILTER (WHERE direction = 'debit'), 0)::float8 AS debits
  FROM app.ledger_entries GROUP BY currency ORDER BY currency`; // exact up to 2^53 cents

const BALANCES = `
  SELECT account, currency, coalesce(sum(amount_cents) FILTER (WHERE direction = 'debit'), 0)::float8 AS debits,
         coalesce(sum(amount_cents) FILTER (WHERE direction = 'credit'), 0)::float8 AS credits
  FROM app.ledger_postings GROUP BY account, currency ORDER BY account, currency`; // exact up to 2^53 cents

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

const toRecordedEvent = (row: ProcessedEventRow): RecordedEvent => ({
  eventId: row.event_id,
  type: row.type,
  resourceId: row.resource_id,
  occurredAt: row.occurred_at,
  partition: row.partition,
  offset: row.offset,
  ...(row.amount_cents === null || row.currency === null || row.direction === null
    ? {}
    : { amount: { value: Number(row.amount_cents), currency: row.currency }, direction: row.direction }),
});

/** Parameters 7 to 15 of RECORD: the entry, then its postings, one array for each column. */
function valuesOf(entry: LedgerEntry | undefined): unknown[] {
  const postings = entry ? postingsOf(entry) : [];
  return [
    ...[entry?.payinId, entry?.amountCents, entry?.currency, entry?.direction, entry?.refundId],
    ...[postings.map(p => p.account), postings.map(p => p.direction)],
    ...[postings.map(p => p.amountCents), postings.map(p => p.currency)],
  ];
}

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

  async record(event: ProcessedEvent, entry: LedgerEntry | undefined): Promise<RecordOutcome> {
    const { eventId, type, resourceId, occurredAt, partition, offset } = event;
    const values = [eventId, type, resourceId, occurredAt, partition, offset, ...valuesOf(entry)];
    const [written] = await this.query<{ events: number; entries: number }>(RECORD, values);
    if (written?.events !== 1) return 'duplicate';
    return entry && written.entries === 0 ? alreadyBooked(entry) : 'recorded';
  }

  async list(resourceId?: string): Promise<readonly RecordedEvent[]> {
    return (await this.query<ProcessedEventRow>(LIST, [resourceId])).map(toRecordedEvent);
  }

  totals(): Promise<readonly LedgerTotal[]> {
    return this.query<LedgerTotal>(TOTALS, []);
  }

  async balances(): Promise<readonly AccountBalance[]> {
    return (await this.query<AccountSums>(BALANCES, [])).map(balanceOf);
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
