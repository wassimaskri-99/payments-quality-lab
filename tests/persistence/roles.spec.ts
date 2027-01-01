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
    'DELETE FROM app.accounts',
    'TRUNCATE app.accounts',
    'SELECT * FROM app.pgmigrations',
    'UPDATE app.payin_status_history SET occurred_at = now()',
    'DELETE FROM app.payin_status_history',
    'DELETE FROM app.payins',
    'UPDATE app.webhook_receipts SET received_at = now()',
  ]) {
    test(`role app is refused: ${statement}`, async () => {
      expect((await refusal(appSettings('payments'), statement))?.code).toBe(INSUFFICIENT_PRIVILEGE);
    });
  }

  for (const statement of [
    'UPDATE app.ledger_entries SET amount_cents = 1',
    'DELETE FROM app.ledger_entries',
    'TRUNCATE app.ledger_entries',
    'UPDATE app.ledger_postings SET amount_cents = 1',
    'DELETE FROM app.ledger_postings',
    'TRUNCATE app.ledger_postings',
    'ALTER TABLE app.ledger_entries DISABLE TRIGGER chk_ledger_entries_balanced',
    'DROP FUNCTION app.check_ledger_entry_balanced() CASCADE',
    'SET session_replication_role = replica',
    'UPDATE app.processed_events SET type = type',
    'DELETE FROM app.processed_events',
    'TRUNCATE app.processed_events',
    'CREATE TABLE app.intruder (id int)',
    'DROP TABLE app.ledger_entries',
  ]) {
    test(`role app of the ledger is refused: ${statement}`, async () => {
      expect((await refusal(ledgerAppSettings('ledger'), statement))?.code).toBe(INSUFFICIENT_PRIVILEGE);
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
