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

/** INSERT of a ledger entry and its two postings, in one statement: without them, the commit is refused. */
export function insertEntry(row: Row) {
  const { statement, values } = insert('ledger_entries', row);
  const postings = `
    INSERT INTO app.ledger_postings (entry_id, account, direction, amount_cents, currency)
    SELECT id, 'beneficiary_payable', direction, amount_cents, currency FROM entry
    UNION ALL
    SELECT id, 'mangopay_clearing', CASE direction WHEN 'credit' THEN 'debit' ELSE 'credit' END, amount_cents, currency FROM entry`;
  return { statement: `WITH entry AS (${statement} RETURNING *) ${postings}`, values };
}
