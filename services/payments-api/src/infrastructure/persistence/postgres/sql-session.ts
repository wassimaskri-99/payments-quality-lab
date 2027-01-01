import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { storageError } from './storage-error.js';

/** Runs statements: on the pool (each one alone), or inside a transaction. Errors come out without row values. */
export class SqlSession {
  constructor(private readonly target: Pick<Pool | PoolClient, 'query'>) {}

  async query<R extends QueryResultRow>(sql: string, values: readonly unknown[] = []): Promise<readonly R[]> {
    try {
      return (await this.target.query<R>(sql, [...values])).rows;
    } catch (error) {
      throw storageError(error);
    }
  }

  /** Number of rows written by an INSERT, UPDATE or DELETE. */
  async execute(sql: string, values: readonly unknown[] = []): Promise<number> {
    try {
      return (await this.target.query(sql, [...values])).rowCount ?? 0;
    } catch (error) {
      throw storageError(error);
    }
  }
}
