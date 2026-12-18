import { readFileSync } from 'node:fs';
import { expect, test } from '@support/persistence-test';
import { catalogueOf } from '@support/schema-catalogue';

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

test.describe('docs/data/schema.md = migrated schema (persistence)', () => {
  test('columns: same tables, names, types and nullability, in the same order', async ({ database }) => {
    const documented = tableUnder('Colonnes').map(([table, column, type, nullable]) => ({
      table,
      column,
      type,
      nullable: nullable === 'oui',
    }));
    const { columns } = await catalogueOf(database);
    const sorted = (list: typeof documented) => [...list].sort((a, b) => a.table!.localeCompare(b.table!));
    expect(sorted(documented)).toEqual(sorted(columns));
  });

  test('constraints: same names and definitions, named pk_/uq_/fk_/chk_', async ({ database }) => {
    const { constraints } = await catalogueOf(database);
    expect(rules('Contraintes')).toEqual([...constraints].sort(byName));
    expect(constraints.filter(c => !/^(pk|uq|fk|chk)_/.test(c.name))).toEqual([]);
  });

  test('indexes: same names and definitions, named ix_', async ({ database }) => {
    const { indexes } = await catalogueOf(database);
    expect(rules('Index')).toEqual([...indexes].sort(byName));
    expect(indexes.filter(i => !i.name.startsWith('ix_'))).toEqual([]);
  });

  test('rights of the role app: the same, table by table', async ({ database }) => {
    const documented = tableUnder('Droits du rôle `payments_app`')
      .filter(([, rights]) => rights !== 'aucun')
      .map(([table, rights]) => ({ table, rights: rights!.replaceAll('`', '').split(', ').sort().join(', ') }))
      .sort((a, b) => a.table!.localeCompare(b.table!));
    expect(documented).toEqual((await catalogueOf(database)).rights);
  });

  test('the mermaid diagram shows every table and column', async ({ database }) => {
    const { columns } = await catalogueOf(database);
    const expected: Record<string, string[]> = {};
    for (const { table, column } of columns) (expected[table] ??= []).push(column);
    expect(diagram()).toEqual(expected);
  });

  test('every table and every index has a COMMENT', async ({ database }) => {
    expect((await catalogueOf(database)).uncommented).toEqual([]);
  });
});
