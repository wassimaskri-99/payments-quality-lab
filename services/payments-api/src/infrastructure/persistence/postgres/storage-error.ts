import { ApplicationError } from '../../../application/application-error.js';

// SQLSTATE classes that mean "this statement is wrong", not "the database has a problem":
// 22 data exception, 23 constraint violation, 42 syntax error or missing right.
const REFUSED = /^(22|23|42)/;

const field = (error: unknown, name: 'code' | 'constraint'): string | undefined => {
  if (typeof error !== 'object' || error === null || !(name in error)) return undefined;
  const value = (error as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : undefined;
};

/** SQLSTATE or network code of a failure, e.g. "57014" or "ECONNREFUSED"; pg's own timeouts have none. */
export const storageFailureReason = (error: unknown): string => field(error, 'code') ?? 'TIMEOUT';

/**
 * PostgreSQL error -> error of this application. The original error is dropped on purpose: its `detail`
 * contains the values of the row ("Failing row contains (..., wassim@...)"), which must never reach a log.
 */
export function storageError(error: unknown): Error {
  const reason = storageFailureReason(error);
  if (REFUSED.test(reason)) {
    const constraint = field(error, 'constraint');
    return new Error(`Storage refused the statement (SQLSTATE ${reason}${constraint ? `, ${constraint}` : ''})`);
  }
  return new ApplicationError('STORAGE_UNAVAILABLE', 'Storage unavailable, retry later', { reason });
}
