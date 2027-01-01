import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { balanceOf, type AccountSums } from '@ledger-worker/domain/ledger';
import { type Connection, ledgerAppSettings, ledgerMigratorSettings, migrate, sql } from '@support/database';
import { insert, insertEntry, type Row } from '@support/insert';
import { expect, test } from '@support/persistence-test';

// PostgreSQL itself keeps the ledger balanced, whatever the code writes: the worker writes through the repository
// (ledger.spec.ts), here every statement is written by hand, with the role of the worker unless the test says otherwise.
const CHECK = '23514';
const hex = (bytes: number) => randomBytes(bytes).toString('hex');

/** Runs the statements in one transaction; `at` is the statement that was refused. */
async function transaction(target: Connection, statements: readonly string[]) {
  const client = new Client(target);
  await client.connect();
  try {
    for (const at of ['BEGIN', ...statements, 'COMMIT']) {
      const error = await client.query(at).then(
        () => undefined,
        (e: { code?: string; constraint?: string }) => e,
      );
      if (error) return { at, code: error.code, constraint: error.constraint };
    }
    return 'committed';
  } finally {
    await client.end();
  }
}

const anEvent = (eventId: string) =>
  `INSERT INTO app.processed_events (event_id, type, resource_id, occurred_at, partition, "offset")
   VALUES ('${eventId}', 'PAYIN_NORMAL_SUCCEEDED', 'payin_m_1', now(), 0, 0)`;
const anEntry = (eventId: string) =>
  `INSERT INTO app.ledger_entries (event_id, payin_id, amount_cents, currency, direction)
   VALUES ('${eventId}', 'pay_${hex(6)}', 2500, 'EUR', 'credit')`;
type PostingValues = readonly [account: string, direction: string, cents: number, currency?: string];
const CLEARING = ['mangopay_clearing', 'debit', 2500] as const;
const PAYABLE = ['beneficiary_payable', 'credit', 2500] as const;
const aPosting = (eventId: string, [account, direction, cents, currency = 'EUR']: PostingValues) =>
  `INSERT INTO app.ledger_postings (entry_id, account, direction, amount_cents, currency)
   SELECT id, '${account}', '${direction}', ${cents}, '${currency}' FROM app.ledger_entries WHERE event_id = '${eventId}'`;
const booked = (eventId: string, ...postings: readonly PostingValues[]) => [
  anEvent(eventId),
  anEntry(eventId),
  ...postings.map(p => aPosting(eventId, p)),
];

test.describe('Double entry kept by PostgreSQL (persistence)', () => {
  test('a balanced entry is accepted, in any order and over several statements', async ({ ledgerDatabase }) => {
    const eventId = `evt_${hex(12)}`;
    expect(await transaction(ledgerAppSettings(ledgerDatabase), booked(eventId, PAYABLE, CLEARING))).toBe('committed');
  });

  for (const [what, postings] of [
    ['no posting at all', []],
    ['one posting only', [CLEARING]],
    ['debits above credits', [['mangopay_clearing', 'debit', 2501], PAYABLE]],
    ['credits above debits', [CLEARING, ['beneficiary_payable', 'credit', 2501]]],
    ['two debits', [CLEARING, ['beneficiary_payable', 'debit', 2500]]],
    ['balanced, but not of the amount of the entry', [CLEARING, PAYABLE].map(([a, d]) => [a, d, 2400] as const)],
    ['two currencies', [CLEARING, ['beneficiary_payable', 'credit', 2500, 'USD']]],
    ['another currency than the entry', [CLEARING, PAYABLE].map(p => [...p, 'USD'] as const)],
    [
      'the two accounts the wrong way round',
      [
        ['mangopay_clearing', 'credit', 2500],
        ['beneficiary_payable', 'debit', 2500],
      ],
    ],
  ] as const satisfies readonly (readonly [string, readonly PostingValues[]])[]) {
    test(`refused at the commit, and nothing is left: ${what}`, async ({ ledgerDatabase }) => {
      const target = ledgerAppSettings(ledgerDatabase);
      const eventId = `evt_${hex(12)}`;
      expect(await transaction(target, booked(eventId, ...postings))).toEqual({
        at: 'COMMIT',
        code: CHECK,
        constraint: 'chk_ledger_entries_balanced',
      });
      expect(await sql(target, 'SELECT 1 FROM app.processed_events WHERE event_id = $1', [eventId])).toEqual([]);
    });
  }

  test('a posting added later to a balanced entry is refused', async ({ ledgerDatabase }) => {
    const target = ledgerAppSettings(ledgerDatabase);
    const eventId = `evt_${hex(12)}`;
    await transaction(target, booked(eventId, CLEARING, PAYABLE));
    const late = await transaction(target, [aPosting(eventId, CLEARING)]);
    expect(late).toMatchObject({ code: '23505', constraint: 'pk_ledger_postings' });
  });

  for (const [what, statement] of [
    ['deletes one posting', `DELETE FROM app.ledger_postings WHERE account = 'mangopay_clearing'`],
    ['changes one amount', `UPDATE app.ledger_postings SET amount_cents = 1 WHERE account = 'mangopay_clearing'`],
  ] as const) {
    test(`even the owner of the tables is refused when it ${what}`, async ({ freshLedger }) => {
      const owner = ledgerMigratorSettings(freshLedger);
      await transaction(owner, booked(`evt_${hex(12)}`, CLEARING, PAYABLE));
      expect(await transaction(owner, [statement])).toEqual({
        at: 'COMMIT',
        code: CHECK,
        constraint: 'chk_ledger_postings_balanced',
      });
    });
  }

  test('a change of the amount of an entry alone is refused too', async ({ freshLedger }) => {
    const owner = ledgerMigratorSettings(freshLedger);
    await transaction(owner, booked(`evt_${hex(12)}`, CLEARING, PAYABLE));
    expect(await transaction(owner, ['UPDATE app.ledger_entries SET amount_cents = 1'])).toMatchObject({
      at: 'COMMIT',
      constraint: 'chk_ledger_entries_balanced',
    });
  });
});

test.describe('Migration to double entry (persistence)', () => {
  const entry = (changes: Row): Row => ({
    event_id: `evt_${hex(12)}`,
    payin_id: `pay_${hex(6)}`,
    amount_cents: 2500,
    currency: 'EUR',
    direction: 'credit',
    ...changes,
  });
  const refund = { direction: 'debit', refund_id: `ref_${hex(6)}`, amount_cents: 1000 };

  /** Before this migration, an entry had no posting. */
  const store = async (target: Connection, row: Row, statementOf: typeof insertEntry) => {
    await sql(target, anEvent(String(row['event_id'])));
    const { statement, values } = statementOf(row);
    await sql(target, statement, values);
  };

  test('the entries already there get their postings; down and up again gives the same', async ({ emptyDatabases }) => {
    const { ledger } = emptyDatabases;
    const target = ledgerAppSettings(ledger);
    await migrate('ledger', ledger, 'up', 2);
    for (const row of [entry({}), entry(refund), entry({ currency: 'GBP', amount_cents: 300 })]) {
      await store(target, row, r => insert('ledger_entries', r));
    }
    const before = await sql(target, 'SELECT * FROM app.ledger_entries ORDER BY id');

    await migrate('ledger', ledger, 'up');
    const postings = () =>
      sql(
        target,
        `SELECT account, direction, amount_cents::int AS cents, currency FROM app.ledger_postings ORDER BY entry_id, account`,
      );
    const expected = [
      { account: 'beneficiary_payable', direction: 'credit', cents: 2500, currency: 'EUR' },
      { account: 'mangopay_clearing', direction: 'debit', cents: 2500, currency: 'EUR' },
      { account: 'beneficiary_payable', direction: 'debit', cents: 1000, currency: 'EUR' },
      { account: 'mangopay_clearing', direction: 'credit', cents: 1000, currency: 'EUR' },
      { account: 'beneficiary_payable', direction: 'credit', cents: 300, currency: 'GBP' },
      { account: 'mangopay_clearing', direction: 'debit', cents: 300, currency: 'GBP' },
    ];
    expect(await postings()).toEqual(expected);
    await store(target, entry({}), insertEntry);

    await migrate('ledger', ledger, 'down');
    expect((await sql(target, 'SELECT * FROM app.ledger_entries ORDER BY id')).slice(0, 3)).toEqual(before);
    await store(target, entry({}), r => insert('ledger_entries', r)); // the worker of before works again
    await migrate('ledger', ledger, 'up');
    expect((await postings()).slice(0, 6)).toEqual(expected);
    const sums = await sql<AccountSums>(
      target,
      `SELECT account, currency, coalesce(sum(amount_cents) FILTER (WHERE direction = 'debit'), 0)::int AS debits,
              coalesce(sum(amount_cents) FILTER (WHERE direction = 'credit'), 0)::int AS credits
       FROM app.ledger_postings WHERE currency = 'EUR' GROUP BY 1, 2`,
    );
    expect(sums.map(s => balanceOf(s).balance)).toEqual([6500, 6500]);
  });
});
