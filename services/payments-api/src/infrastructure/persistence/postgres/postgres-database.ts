import { Pool, type QueryResultRow } from 'pg';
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
}

/** Problems that no request reports: for the logs. */
export type StorageProblem = 'idle database connection lost' | 'storage not ready';
export type OnStorageProblem = (problem: StorageProblem, reason: string) => void;

/**
 * The connection pool of payments-api: bounded size, bounded waits. Every statement borrows a connection and
 * gives it back at once. Errors leave this class without any value of the row (personal data).
 */
export class PostgresDatabase {
  private readonly pool: Pool;

  constructor(
    settings: PostgresSettings,
    private readonly onProblem: OnStorageProblem,
  ) {
    this.pool = new Pool({
      host: settings.host,
      port: settings.port,
      database: settings.database,
      user: settings.user,
      password: settings.password,
      max: settings.poolMax,
      connectionTimeoutMillis: settings.connectTimeoutMs, // also the wait for a free connection
      statement_timeout: settings.queryTimeoutMs, // PostgreSQL stops the statement...
      query_timeout: settings.queryTimeoutMs + 250, // ...and the client gives up when the server is silent
      application_name: 'payments-api',
    });
    // without a listener, a connection lost while idle would crash the process
    this.pool.on('error', error => onProblem('idle database connection lost', storageFailureReason(error)));
  }

  async query<R extends QueryResultRow>(sql: string, values: readonly unknown[] = []): Promise<readonly R[]> {
    try {
      return (await this.pool.query<R>(sql, [...values])).rows;
    } catch (error) {
      throw storageError(error);
    }
  }

  /** Number of rows written by an INSERT, UPDATE or DELETE. */
  async execute(sql: string, values: readonly unknown[]): Promise<number> {
    try {
      return (await this.pool.query(sql, [...values])).rowCount ?? 0;
    } catch (error) {
      throw storageError(error);
    }
  }

  /** Ready = the database answers in time and the migrations have been run. */
  async isReady(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1 FROM app.payers, app.idempotency_keys LIMIT 0');
      return true;
    } catch (error) {
      this.onProblem('storage not ready', storageFailureReason(error));
      return false;
    }
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
