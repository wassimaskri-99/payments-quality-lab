import { readFileSync } from 'node:fs';
import { expect, test } from '@support/persistence-test';
import { catalogueOf, checksReadAgain } from '@support/schema-catalogue';

// docs/data/schema.md is the expected schema; the migrated database is the real one. They must be the same.
const doc = readFileSync('docs/data/schema.md', 'utf8');

/** Rows of the Markdown table under `## <title>`, without header; backticks removed, `\|` unescaped. */
function tableUnder(title: string): string[][] {
  const section = doc.split(/^## /m).find(s => s.startsWith(`${title}\n`)) ?? '';
  return section
    .split('\n')
    .filter(line => line.startsWith('|'))
    .slice(2)
    .map(line =>
      line
        .slice(1, line.lastIndexOf('|'))
        .split(/(?<!\\)\|/)
        .map(cell =>
          cell
            .trim()
            .replaceAll('\\|', '|')
            .replace(/^`(.*)`$/, '$1'),
        ),
    );
}

/** Entities of the mermaid diagram: table -> column names. */
function diagram(): Record<string, string[]> {
  const entities = doc.matchAll(/^ {2}(\w+) \{\n([^}]*)\}/gm);
  return Object.fromEntries(
    [...entities].map(([, name, body]) => [
      name,
      body!
        .trim()
        .split('\n')
        .map(line => line.trim().split(' ')[1]),
    ]),
  );
}

const byName = (a: { table: string; name: string }, b: { table: string; name: string }) =>
  a.table.localeCompare(b.table) || a.name.localeCompare(b.name);
const rules = (title: string) =>
  tableUnder(title)
    .map(([table, name, definition]) => ({ table, name, definition }) as { table: string; name: string })
    .sort(byName);

/** Tables of the two databases together: their names are different. */
async function bothCatalogues(payments: string, ledger: string) {
  const [a, b] = await Promise.all([catalogueOf(payments), catalogueOf(ledger)]);
  return {
    columns: [...a.columns, ...b.columns],
    constraints: [...a.constraints, ...b.constraints],
    indexes: [...a.indexes, ...b.indexes],
    rights: [...a.rights, ...b.rights].sort((x, y) => x.table.localeCompare(y.table)),
    uncommented: [...a.uncommented, ...b.uncommented],
    triggers: [...a.triggers, ...b.triggers],
    functions: [...a.functions, ...b.functions],
  };
}

test.describe('docs/data/schema.md = migrated schema (persistence)', () => {
  test('columns: same tables, names, types and nullability, in the same order', async ({
    database,
    ledgerDatabase,
  }) => {
    const documented = tableUnder('Colonnes').map(([table, column, type, nullable]) => ({
      table,
      column,
      type,
      nullable: nullable === 'oui',
    }));
    const { columns } = await bothCatalogues(database, ledgerDatabase);
    const sorted = (list: typeof documented) => [...list].sort((a, b) => a.table!.localeCompare(b.table!));
    expect(sorted(documented)).toEqual(sorted(columns));
  });

  test('constraints: same names and definitions, named pk_/uq_/fk_/chk_', async ({ database, ledgerDatabase }) => {
    const { constraints } = await bothCatalogues(database, ledgerDatabase);
    expect(rules('Contraintes')).toEqual([...constraints].sort(byName));
    expect(constraints.filter(c => !/^(pk|uq|fk|chk)_/.test(c.name))).toEqual([]);
  });

  // A backup holds the text PostgreSQL gives of a CHECK: read again, it must give the same text, or the restore drill
  // sees another schema. "a BETWEEN 1 AND 2 AND b" does not: its brackets change.
  for (const service of ['database', 'ledgerDatabase'] as const) {
    test(`checks: the same after a backup and a restore (${service})`, async ({ database, ledgerDatabase }) => {
      const name = { database, ledgerDatabase }[service];
      const checks = (await catalogueOf(name)).constraints.filter(({ definition }) => definition.startsWith('CHECK'));
      expect(checks.length).toBeGreaterThan(0);
      expect(await checksReadAgain(name, checks)).toEqual(checks);
    });
  }

  test('indexes: same names and definitions, named ix_ (uq_ when unique)', async ({ database, ledgerDatabase }) => {
    const { indexes } = await bothCatalogues(database, ledgerDatabase);
    expect(rules('Index')).toEqual([...indexes].sort(byName));
    expect(indexes.filter(i => !i.name.startsWith(i.definition.startsWith('UNIQUE') ? 'uq_' : 'ix_'))).toEqual([]);
  });

  test('triggers: same names and definitions; each calls a documented function', async ({
    database,
    ledgerDatabase,
  }) => {
    const { triggers, functions } = await bothCatalogues(database, ledgerDatabase);
    expect(rules('Triggers')).toEqual([...triggers].sort(byName));
    expect(tableUnder('Fonctions').map(([name]) => name)).toEqual(functions.map(f => f.name));
    expect(functions.filter(f => f.comment === null)).toEqual([]);
  });

  test('rights of the role app: the same, table by table', async ({ database, ledgerDatabase }) => {
    const documented = tableUnder("Droits des rôles d'exécution")
      .filter(([, rights]) => rights !== 'aucun')
      .map(([table, rights]) => ({ table, rights: rights!.replaceAll('`', '').split(', ').sort().join(', ') }))
      .sort((a, b) => a.table!.localeCompare(b.table!));
    expect(documented).toEqual((await bothCatalogues(database, ledgerDatabase)).rights);
  });

  test('the mermaid diagram shows every table and column', async ({ database, ledgerDatabase }) => {
    const { columns } = await bothCatalogues(database, ledgerDatabase);
    const expected: Record<string, string[]> = {};
    for (const { table, column } of columns) (expected[table] ??= []).push(column);
    expect(diagram()).toEqual(expected);
  });

  test('every table and every index has a COMMENT', async ({ database, ledgerDatabase }) => {
    expect((await bothCatalogues(database, ledgerDatabase)).uncommented).toEqual([]);
  });
});
