import { ApplicationError } from '../../../application/application-error.js';

// SQLSTATE classes that mean "this statement is wrong", not "the database has a problem":
// 22 data exception, 23 constraint violation, 42 syntax error or missing right. Except 42P01, undefined table:
// the migrations have not been run yet, which /ready reports too.
const REFUSED = /^(22|23|42(?!P01))/;

const field = (error: unknown, name: 'code' | 'constraint'): string | undefined => {
  if (typeof error !== 'object' || error === null || !(name in error)) return undefined;
  const value = (error as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : undefined;
};

/** The errors `pg` raises itself only have a message (fixed texts, without data). */
function reasonWithoutCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/timeout/i.test(message)) return 'TIMEOUT';
  return message.startsWith('Connection terminated') ? 'CONNECTION_LOST' : 'UNKNOWN';
}

/** Cause of a failure for the logs: SQLSTATE ("57014"), network code ("ECONNREFUSED") or one of the words above. */
export const storageFailureReason = (error: unknown): string => field(error, 'code') ?? reasonWithoutCode(error);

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
