export type Row = Record<string, unknown>;

/** INSERT of one row, values as parameters (tests of the constraints). */
export const insert = (table: string, row: Row) => ({
  statement: `INSERT INTO app.${table} (${Object.keys(row)
    .map(column => `"${column}"`)
    .join(', ')})
              VALUES (${Object.keys(row)
                .map((_, i) => `$${i + 1}`)
                .join(', ')})`,
  values: Object.values(row),
});
