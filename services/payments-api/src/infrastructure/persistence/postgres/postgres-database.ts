import { Pool } from 'pg';
import { SqlSession } from './sql-session.js';
import { storageError, storageFailureReason } from './storage-error.js';

export interface PostgresSettings {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly poolMax: number;
  readonly connectTimeoutMs: number;
  readonly queryTimeoutMs: number;
  /** The server ends a transaction left idle this long (a process cut from the network keeps its locks otherwise). */
  readonly idleTransactionTimeoutMs: number;
}

/** Problems that no request reports: for the logs. */
export type StorageProblem = 'database connection lost' | 'storage not ready';
export type OnStorageProblem = (problem: StorageProblem, reason: string) => void;

// every table the service needs, so a missing migration is seen by /ready
const READY = `SELECT 1 FROM app.payers, app.idempotency_keys, app.payins, app.payin_status_history,
  app.webhook_receipts, app.outbox, app.accounts, app.sessions,
  app.login_attempts, app.refunds LIMIT 0`;

/**
 * The connection pool of payments-api: bounded size, bounded waits. A statement borrows a connection and gives
 * it back at once; a transaction keeps one until it ends.
 */
export class PostgresDatabase extends SqlSession {
  private readonly pool: Pool;

  constructor(
    settings: PostgresSettings,
    private readonly onProblem: OnStorageProblem,
  ) {
    const pool = new Pool({
      host: settings.host,
      port: settings.port,
      database: settings.database,
      user: settings.user,
      password: settings.password,
      max: settings.poolMax,
      connectionTimeoutMillis: settings.connectTimeoutMs, // also the wait for a free connection
      statement_timeout: settings.queryTimeoutMs, // PostgreSQL stops the statement...
      query_timeout: settings.queryTimeoutMs + 250, // ...and the client gives up when the server is silent
      idle_in_transaction_session_timeout: settings.idleTransactionTimeoutMs,
      application_name: 'payments-api',
    });
    super(pool);
    this.pool = pool;
    // without a listener, a lost connection would crash the process: here for idle ones, below for borrowed ones
    pool.on('error', this.onConnectionLost);
  }

  /** Commits what `work` wrote when it resolves; writes nothing when it rejects. */
  async transaction<T>(work: (tx: SqlSession) => Promise<T>): Promise<T> {
    const client = await this.pool.connect().catch((error: unknown) => {
      throw storageError(error);
    });
    client.on('error', this.onConnectionLost);
    const tx = new SqlSession(client);
    let healthy = true;
    try {
      await tx.execute('BEGIN');
      const result = await work(tx);
      await tx.execute('COMMIT');
      return result;
    } catch (error) {
      // a connection that cannot even roll back is closed: PostgreSQL then cancels the transaction itself
      healthy = await tx.execute('ROLLBACK').then(
        () => true,
        () => false,
      );
      throw error;
    } finally {
      client.off('error', this.onConnectionLost);
      client.release(!healthy);
    }
  }

  /** Ready = the database answers in time and the migrations have been run. */
  async isReady(): Promise<boolean> {
    try {
      await this.pool.query(READY);
      return true;
    } catch (error) {
      this.onProblem('storage not ready', storageFailureReason(error));
      return false;
    }
  }

  close(): Promise<void> {
    return this.pool.end();
  }

  private readonly onConnectionLost = (error: Error): void =>
    this.onProblem('database connection lost', storageFailureReason(error));
}
