import { migrate, migratorSettings, sql } from '@support/database';
import { expect, test } from '@support/persistence-test';
import { catalogueOf } from '@support/schema-catalogue';

test.describe('Migrations (persistence)', () => {
  test('up on an empty database, then down to nothing, then up again gives the same schema', async ({
    emptyDatabase,
  }) => {
    await migrate(emptyDatabase, 'up');
    const first = await catalogueOf(emptyDatabase);
    expect(first.columns.length).toBeGreaterThan(0);

    const [done] = await sql<{ n: number }>(
      migratorSettings(emptyDatabase),
      'SELECT count(*)::int AS n FROM app.pgmigrations',
    );
    await migrate(emptyDatabase, 'down', done!.n);
    expect(await catalogueOf(emptyDatabase)).toEqual({
      columns: [],
      constraints: [],
      indexes: [],
      rights: [],
      uncommented: [],
    });

    await migrate(emptyDatabase, 'up');
    expect(await catalogueOf(emptyDatabase)).toEqual(first);
  });

  test('a second "up" changes nothing', async ({ freshDatabase }) => {
    const before = await catalogueOf(freshDatabase);
    await migrate(freshDatabase, 'up');
    expect(await catalogueOf(freshDatabase)).toEqual(before);
  });
});
