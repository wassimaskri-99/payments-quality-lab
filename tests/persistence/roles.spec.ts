import {
  adminSettings,
  appSettings,
  ledgerAppSettings,
  ledgerMigratorSettings,
  migratorSettings,
  refusal,
  sql,
} from '@support/database';
import { expect, test } from '@support/persistence-test';

const INSUFFICIENT_PRIVILEGE = '42501';

// On the real databases `payments` and `ledger`, as created by infra/postgres/init.
test.describe('Database roles (persistence)', () => {
  for (const statement of [
    'CREATE TABLE app.intruder (id int)',
    'CREATE TABLE public.intruder (id int)',
    'CREATE SCHEMA intruder',
    'CREATE TEMP TABLE intruder (id int)',
    'ALTER TABLE app.payers ADD COLUMN intruder int',
    'DROP TABLE app.payers',
    'TRUNCATE app.payers',
    'UPDATE app.payers SET first_name = first_name',
    'DELETE FROM app.payers',
    'SELECT * FROM app.pgmigrations',
  ]) {
    test(`role app is refused: ${statement}`, async () => {
      expect((await refusal(appSettings('payments'), statement))?.code).toBe(INSUFFICIENT_PRIVILEGE);
    });
  }

  test('each app role connects to its own database', async () => {
    expect(await sql(appSettings('payments'), 'SELECT current_user::text AS role')).toEqual([{ role: 'payments_app' }]);
    expect(await sql(ledgerAppSettings('ledger'), 'SELECT current_user::text AS role')).toEqual([
      { role: 'ledger_app' },
    ]);
  });

  test('no role, app or migrator, can even connect to the database of the other service', async () => {
    for (const target of [
      appSettings('ledger'),
      migratorSettings('ledger'),
      ledgerAppSettings('payments'),
      ledgerMigratorSettings('payments'),
    ]) {
      expect((await refusal(target, 'SELECT 1'))?.code, target.user).toBe(INSUFFICIENT_PRIVILEGE);
    }
  });

  test('the server never writes the values of a refused row to its own log', async () => {
    expect(await sql(adminSettings('postgres'), 'SHOW log_error_verbosity')).toEqual([
      { log_error_verbosity: 'terse' },
    ]);
  });
});
