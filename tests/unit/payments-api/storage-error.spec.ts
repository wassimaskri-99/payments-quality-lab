import { test, expect } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import { storageError } from '@payments-api/infrastructure/persistence/postgres/storage-error';

const pgError = (fields: object) => Object.assign(new Error('original message with ada@example.com'), fields);

test.describe('PostgreSQL error -> application error (unit)', () => {
  for (const [what, error, reason] of [
    ['deadlock', pgError({ code: '40P01' }), '40P01'],
    ['statement timeout', pgError({ code: '57014' }), '57014'],
    ['database shutting down', pgError({ code: '57P01' }), '57P01'],
    ['too many connections', pgError({ code: '53300' }), '53300'],
    ['wrong password', pgError({ code: '28P01' }), '28P01'],
    ['connection refused', pgError({ code: 'ECONNREFUSED' }), 'ECONNREFUSED'],
    ['database not migrated yet (/ready says so too)', pgError({ code: '42P01' }), '42P01'],
    ['connection cut', new Error('Connection terminated unexpectedly'), 'CONNECTION_LOST'],
    ['something else without a code', new Error('surprise'), 'UNKNOWN'],
    ["pg's own timeout, without a code", new Error('Query read timeout'), 'TIMEOUT'],
  ] as const) {
    test(`${what} is STORAGE_UNAVAILABLE, the cause in the details`, () => {
      const result = storageError(error);
      expect(result).toBeInstanceOf(ApplicationError);
      expect(result).toMatchObject({
        code: 'STORAGE_UNAVAILABLE',
        message: 'Storage unavailable, retry later',
        details: { reason },
      });
    });
  }

  test('a violated constraint is a bug, not an outage: named, without the values of the row', () => {
    const result = storageError(
      pgError({
        code: '23514',
        constraint: 'chk_payers_email',
        detail: 'Failing row contains (usr_1, ada@example.com)',
      }),
    );
    expect(result).not.toBeInstanceOf(ApplicationError);
    expect(result.message).toBe('Storage refused the statement (SQLSTATE 23514, chk_payers_email)');
    expect(JSON.stringify([result, result.stack, result.cause])).not.toContain('ada@example.com');
  });

  test('a missing right is a bug too', () => {
    expect(storageError(pgError({ code: '42501' })).message).toBe('Storage refused the statement (SQLSTATE 42501)');
  });
});
