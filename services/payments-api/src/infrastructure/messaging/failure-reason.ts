import { ApplicationError } from '../../application/application-error.js';

/** For the logs: the cause of a storage failure (SQLSTATE, network code), otherwise the message of the error. */
export function failureReason(error: unknown): string {
  if (error instanceof ApplicationError && error.details['reason'] !== undefined) {
    return `${error.code} (${error.details['reason']})`;
  }
  return error instanceof Error ? error.message : 'unknown error';
}
