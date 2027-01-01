import { adminSettings, migrate, sql } from '@support/database';
import { expect, test } from '@support/persistence-test';
import { catalogueOf } from '@support/schema-catalogue';

test.describe('Migrations (persistence)', () => {
  for (const service of ['payments', 'ledger'] as const) {
    test(`${service}: up on an empty database, down to nothing, up again gives the same schema`, async ({
      emptyDatabases,
    }) => {
      const database = emptyDatabases[service];
      await migrate(service, database, 'up');
      const first = await catalogueOf(database);
      expect(first.columns.length).toBeGreaterThan(0);

      const [done] = await sql<{ n: number }>(
        adminSettings(database),
        'SELECT count(*)::int AS n FROM app.pgmigrations',
      );
      await migrate(service, database, 'down', done!.n);
      const lists = ['columns', 'constraints', 'indexes', 'rights', 'uncommented', 'triggers', 'functions'];
      const nothing = Object.fromEntries(lists.map(name => [name, []]));
      expect(await catalogueOf(database)).toEqual(nothing);

      await migrate(service, database, 'up');
      expect(await catalogueOf(database)).toEqual(first);
      await migrate(service, database, 'up'); // nothing left to do
      expect(await catalogueOf(database)).toEqual(first);
    });
  }
});
