import { readdirSync, readFileSync } from 'node:fs';
import { adminSettings, sql } from '@support/database';
import { expect, test } from '@support/persistence-test';

// A query that no longer matches the schema is found by the person woken up at night, unless it is run here.
const QUERY = /psql -U postgres -d (payments|ledger) -c "([^"]+)"/g;
const queries = readdirSync('docs/runbooks').flatMap(file =>
  [...readFileSync(`docs/runbooks/${file}`, 'utf8').matchAll(QUERY)].map(([, database, query = '']) => ({
    file,
    database,
    query,
  })),
);

test('the runbooks have queries', () => {
  expect(queries.length).toBeGreaterThan(5);
});

for (const [i, { file, database: service, query }] of queries.entries()) {
  test(`${file}, query ${i + 1}: it runs, and only reads`, async ({ database, ledgerDatabase }) => {
    const target = adminSettings(service === 'payments' ? database : ledgerDatabase);
    await sql(target, `BEGIN READ ONLY; ${query}; COMMIT`);
  });
}
