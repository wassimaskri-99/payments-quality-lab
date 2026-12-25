import { randomBytes } from 'node:crypto';
import { test as base } from '@playwright/test';
import { adminSettings, type Service, sql } from './database';

/** A copy of a database prepared by tests/support/postgres-server.ts, deleted after use. */
async function withCopy(service: Service, state: string, use: (name: string) => Promise<void>): Promise<void> {
  const name = `test_${process.pid}_${randomBytes(4).toString('hex')}`;
  const admin = adminSettings('postgres');
  await sql(admin, `CREATE DATABASE ${name} TEMPLATE ${service}_${state} OWNER ${service}_migrator`);
  await use(name);
  await sql(admin, `DROP DATABASE ${name} WITH (FORCE)`);
}

/** Isolation: migrated databases shared by the tests of a Playwright worker, or fresh ones for one test. */
export const test = base.extend<
  { emptyDatabases: Record<Service, string>; freshDatabase: string; freshLedger: string },
  { migrated: string; unmigrated: string; database: string; ledgerDatabase: string }
>({
  migrated: ['template', { option: true, scope: 'worker' }],
  unmigrated: ['empty', { option: true, scope: 'worker' }],
  database: [({ migrated }, use) => withCopy('payments', migrated, use), { scope: 'worker' }],
  ledgerDatabase: [({ migrated }, use) => withCopy('ledger', migrated, use), { scope: 'worker' }],
  /** Migrated, without any row. */
  freshDatabase: ({ migrated }, use) => withCopy('payments', migrated, use),
  freshLedger: ({ migrated }, use) => withCopy('ledger', migrated, use),
  /** Roles and schema, no migration run. */
  emptyDatabases: ({ unmigrated }, use) =>
    withCopy('payments', unmigrated, payments => withCopy('ledger', unmigrated, ledger => use({ payments, ledger }))),
});
export { expect } from '@playwright/test';
