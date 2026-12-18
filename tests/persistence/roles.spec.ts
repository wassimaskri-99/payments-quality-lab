import { appSettings, ledgerAppSettings, refusal, sql } from '@support/database';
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

  test('no app role can even connect to the database of the other service', async () => {
    expect((await refusal(appSettings('ledger'), 'SELECT 1'))?.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect((await refusal(ledgerAppSettings('payments'), 'SELECT 1'))?.code).toBe(INSUFFICIENT_PRIVILEGE);
  });
});
