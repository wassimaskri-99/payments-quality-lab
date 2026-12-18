import { randomBytes } from 'node:crypto';
import { test as base } from '@playwright/test';
import { adminSettings, sql } from './database';

const createDatabase = async (template: string) => {
  const name = `test_${process.pid}_${randomBytes(4).toString('hex')}`;
  await sql(adminSettings('postgres'), `CREATE DATABASE ${name} TEMPLATE ${template} OWNER payments_migrator`);
  return name;
};
const dropDatabase = (name: string) => sql(adminSettings('postgres'), `DROP DATABASE ${name} WITH (FORCE)`);

/** Isolation: one migrated database per Playwright worker, one fresh database per test that asks for it. */
export const test = base.extend<
  { emptyDatabase: string; freshDatabase: string },
  { migratedTemplate: string; emptyTemplate: string; database: string }
>({
  // prepared by tests/support/postgres-server.ts
  migratedTemplate: ['payments_template', { option: true, scope: 'worker' }],
  emptyTemplate: ['payments_empty', { option: true, scope: 'worker' }],
  database: [
    async ({ migratedTemplate }, use) => {
      const name = await createDatabase(migratedTemplate);
      await use(name);
      await dropDatabase(name);
    },
    { scope: 'worker' },
  ],
  /** Roles and schema, no migration run. */
  emptyDatabase: async ({ emptyTemplate }, use) => {
    const name = await createDatabase(emptyTemplate);
    await use(name);
    await dropDatabase(name);
  },
  /** Migrated, without any row. */
  freshDatabase: async ({ migratedTemplate }, use) => {
    const name = await createDatabase(migratedTemplate);
    await use(name);
    await dropDatabase(name);
  },
});
export { expect } from '@playwright/test';
