import { randomBytes, randomUUID } from 'node:crypto';
import { appSettings, ledgerAppSettings, refusal, sql } from '@support/database';
import { insert, insertEntry, type Row } from '@support/insert';
import { expect, test } from '@support/persistence-test';

// Pay-ins, webhook, outbox and ledger: like constraints.spec.ts, the database refuses what the domain forbids.
const CHECK = '23514';
const UNIQUE = '23505';
const NOT_NULL = '23502';
const FOREIGN_KEY = '23503';
const NOW = new Date('2026-12-18T10:00:00Z');
const hex = (bytes: number) => randomBytes(bytes).toString('hex');

const PAYER = 'usr_000000000001';
const PAYIN = 'pay_000000000001';
const REFUND = 'ref_000000000001';
const payin = (changes: Row = {}): Row => ({
  id: `pay_${hex(6)}`,
  payer_id: PAYER,
  provider_payin_id: `payin_m_${hex(6)}`,
  amount_cents: 2500,
  currency: 'EUR',
  status: 'CREATED',
  return_url: 'http://localhost:5173/return',
  redirect_url: 'http://127.0.0.1:4010/secure-mode',
  created_at: NOW,
  updated_at: NOW,
  ...changes,
});
const history = (changes: Row = {}): Row => ({
  payin_id: PAYIN,
  from_status: 'CREATED',
  to_status: 'SUCCEEDED',
  request_id: randomUUID(),
  occurred_at: NOW,
  ...changes,
});
const receipt = (changes: Row = {}): Row => ({
  event_key: `evt_${hex(12)}`,
  event_type: 'PAYIN_NORMAL_SUCCEEDED',
  resource_id: 'payin_m_1',
  received_at: NOW,
  ...changes,
});
const outbox = (changes: Row = {}): Row => ({
  aggregate_id: 'payin_m_1',
  event_type: 'PAYIN_NORMAL_SUCCEEDED',
  payload: '{}',
  headers: '{}',
  ...changes,
});
const processed = (changes: Row = {}): Row => ({
  event_id: `evt_${hex(12)}`,
  type: 'PAYIN_NORMAL_SUCCEEDED',
  resource_id: 'payin_m_1',
  occurred_at: NOW,
  partition: 0,
  offset: 0,
  ...changes,
});
const entry = (changes: Row = {}): Row => ({
  event_id: `evt_${hex(12)}`,
  payin_id: `pay_${hex(6)}`,
  amount_cents: 1,
  currency: 'EUR',
  direction: 'credit',
  ...changes,
});
const posting = (changes: Row = {}): Row => ({
  entry_id: 1_000_000, // no such entry: the checks of the row come first
  account: 'mangopay_clearing',
  direction: 'debit',
  amount_cents: 1,
  currency: 'EUR',
  ...changes,
});

const TABLES = {
  payins: payin,
  payin_status_history: history,
  webhook_receipts: receipt,
  outbox,
  processed_events: processed,
  ledger_entries: entry,
  ledger_postings: posting,
} as const;
type Table = keyof typeof TABLES;
interface Databases {
  readonly database: string;
  readonly ledgerDatabase: string;
}
const roleOf = (table: Table, { database, ledgerDatabase }: Databases) =>
  ['processed_events', 'ledger_entries', 'ledger_postings'].includes(table)
    ? ledgerAppSettings(ledgerDatabase)
    : appSettings(database);
const refusalOf = (table: Table, changes: Row, databases: Databases) => {
  const row = TABLES[table](changes);
  const { statement, values } = table === 'ledger_entries' ? insertEntry(row) : insert(table, row);
  return refusal(roleOf(table, databases), statement, values);
};

const accepted: [Table, Row][] = [
  ['payins', { amount_cents: 1 }],
  ['payins', { amount_cents: 1_000_000, currency: 'GBP' }],
  ['payins', { status: 'FAILED' }],
  ['payins', { status: 'FAILED', failure_code: '101001' }],
  ['payins', { return_url: `https://${'x'.repeat(2040)}` }],
  ['payin_status_history', {}],
  ['webhook_receipts', { resource_id: 'x'.repeat(128) }],
  ['outbox', { aggregate_id: 'x'.repeat(128), attempts: 0 }],
  ['processed_events', { resource_id: 'x'.repeat(128) }],
];

const refused: [Table, Row, constraint: string][] = [
  ['payins', { id: 'usr_0123456789ab' }, 'chk_payins_id'],
  ['payins', { id: 'pay_0123456789abc' }, 'chk_payins_id'],
  ['payins', { provider_payin_id: '' }, 'chk_payins_provider_payin_id'],
  ['payins', { amount_cents: 0 }, 'chk_payins_amount_cents'],
  ['payins', { amount_cents: 1_000_001 }, 'chk_payins_amount_cents'],
  ['payins', { currency: 'CHF' }, 'chk_payins_currency'],
  ['payins', { status: 'PENDING' }, 'chk_payins_status'],
  ['payins', { failure_code: '101001' }, 'chk_payins_failure_code'],
  ['payins', { status: 'SUCCEEDED', failure_code: '101001' }, 'chk_payins_failure_code'],
  ['payins', { status: 'FAILED', failure_code: 'card declined' }, 'chk_payins_failure_code'],
  ['payins', { return_url: 'javascript:alert(1)' }, 'chk_payins_return_url'],
  ['payins', { return_url: `https://${'x'.repeat(2041)}` }, 'chk_payins_return_url'],
  ['payins', { redirect_url: '' }, 'chk_payins_redirect_url'],
  ['payins', { updated_at: new Date('2026-12-18T09:59:59Z') }, 'chk_payins_updated_at'],
  ['payin_status_history', { from_status: null }, 'chk_payin_status_history_transition'],
  ['payin_status_history', { from_status: 'SUCCEEDED', to_status: 'FAILED' }, 'chk_payin_status_history_transition'],
  ['payin_status_history', { to_status: 'CREATED' }, 'chk_payin_status_history_transition'],
  ['webhook_receipts', { event_key: 'evt_X' }, 'chk_webhook_receipts_event_key'],
  ['webhook_receipts', { event_type: 'payin' }, 'chk_webhook_receipts_event_type'],
  ['webhook_receipts', { resource_id: '' }, 'chk_webhook_receipts_resource_id'],
  ['webhook_receipts', { resource_id: 'x'.repeat(129) }, 'chk_webhook_receipts_resource_id'],
  ['outbox', { aggregate_id: '' }, 'chk_outbox_aggregate_id'],
  ['outbox', { aggregate_id: 'x'.repeat(129) }, 'chk_outbox_aggregate_id'],
  ['outbox', { event_type: 'payin' }, 'chk_outbox_event_type'],
  ['outbox', { attempts: -1 }, 'chk_outbox_attempts'],
  ['processed_events', { event_id: 'evt_X' }, 'chk_processed_events_event_id'],
  ['processed_events', { type: 'payin' }, 'chk_processed_events_type'],
  ['processed_events', { resource_id: '' }, 'chk_processed_events_resource_id'],
  ['processed_events', { resource_id: 'x'.repeat(129) }, 'chk_processed_events_resource_id'],
  ['processed_events', { partition: -1 }, 'chk_processed_events_partition'],
  ['processed_events', { offset: -1 }, 'chk_processed_events_offset'],
  ['ledger_entries', { event_id: 'evt_X' }, 'chk_ledger_entries_event_id'],
  ['ledger_entries', { payin_id: 'payin_m_1' }, 'chk_ledger_entries_payin_id'],
  ['ledger_entries', { amount_cents: 0 }, 'chk_ledger_entries_amount_cents'],
  ['ledger_entries', { currency: 'CHF' }, 'chk_ledger_entries_currency'],
  ['ledger_entries', { direction: 'refund' }, 'chk_ledger_entries_direction'],
  ['ledger_entries', { direction: 'debit' }, 'chk_ledger_entries_direction_refund_id'],
  ['ledger_entries', { refund_id: REFUND }, 'chk_ledger_entries_direction_refund_id'],
  ['ledger_entries', { direction: 'debit', refund_id: 'refund_m_1' }, 'chk_ledger_entries_refund_id'],
  ['ledger_postings', { account: 'fees' }, 'chk_ledger_postings_account'],
  ['ledger_postings', { direction: 'refund' }, 'chk_ledger_postings_direction'],
  ['ledger_postings', { amount_cents: 0 }, 'chk_ledger_postings_amount_cents'],
  ['ledger_postings', { currency: 'CHF' }, 'chk_ledger_postings_currency'],
];

test.describe('Constraints of the payment tables (persistence)', () => {
  test.beforeAll(async ({ database }) => {
    const parents = [
      insert('payers', {
        id: PAYER,
        provider_user_id: 'user_m_constraints',
        first_name: 'Ada',
        last_name: 'Lovelace',
        email: 'ada@example.com',
        created_at: NOW,
      }),
      insert('payins', payin({ id: PAYIN })),
    ];
    for (const { statement, values } of parents) await sql(appSettings(database), statement, values);
  });

  for (const [table, changes] of accepted) {
    test(`${table} accepts ${JSON.stringify(changes).slice(0, 60)}`, async ({ database, ledgerDatabase }) => {
      expect(await refusalOf(table, changes, { database, ledgerDatabase })).toBeUndefined();
    });
  }

  for (const [table, changes, constraint] of refused) {
    test(`${table} refuses ${JSON.stringify(changes).slice(0, 60)} (${constraint})`, async ({
      database,
      ledgerDatabase,
    }) => {
      expect(await refusalOf(table, changes, { database, ledgerDatabase })).toEqual({ code: CHECK, constraint });
    });
  }

  for (const [table, column, constraint] of [
    ['payins', 'id', 'pk_payins'],
    ['payins', 'provider_payin_id', 'uq_payins_provider_payin_id'],
    ['webhook_receipts', 'event_key', 'pk_webhook_receipts'],
    ['processed_events', 'event_id', 'pk_processed_events'],
  ] as const) {
    test(`${table} refuses the same ${column} twice (${constraint})`, async ({ database, ledgerDatabase }) => {
      const first = TABLES[table]();
      const { statement, values } = insert(table, first);
      await sql(roleOf(table, { database, ledgerDatabase }), statement, values);
      const copy = { [column]: first[column] };
      expect(await refusalOf(table, copy, { database, ledgerDatabase })).toEqual({ code: UNIQUE, constraint });
    });
  }

  test('outbox refuses the same id twice (pk_outbox)', async ({ database, ledgerDatabase }) => {
    const id = { id: randomUUID() };
    expect(await refusalOf('outbox', id, { database, ledgerDatabase })).toBeUndefined();
    expect(await refusalOf('outbox', id, { database, ledgerDatabase })).toEqual({
      code: UNIQUE,
      constraint: 'pk_outbox',
    });
  });

  test('ledger: one entry for each event, one credit for each pay-in, one debit for each refund', async ({
    database,
    ledgerDatabase,
  }) => {
    const aStoredEvent = async () => {
      const event = processed();
      const { statement, values } = insert('processed_events', event);
      await sql(ledgerAppSettings(ledgerDatabase), statement, values);
      return event.event_id;
    };
    const [first, second, third] = [await aStoredEvent(), await aStoredEvent(), await aStoredEvent()];
    const payin_id = `pay_${hex(6)}`;
    for (const [changes, constraint] of [
      [{ event_id: first, payin_id }, undefined],
      [{ event_id: first }, 'uq_ledger_entries_event_id'],
      [{ event_id: second, payin_id }, 'uq_ledger_entries_payin_credit'],
      [{ event_id: second, payin_id, direction: 'debit', refund_id: REFUND }, undefined],
      [{ event_id: third, payin_id, direction: 'debit', refund_id: REFUND }, 'uq_ledger_entries_refund_debit'],
      [{ event_id: third, payin_id, direction: 'debit', refund_id: 'ref_000000000002' }, undefined],
    ] as const) {
      const answer = constraint && { code: UNIQUE, constraint };
      expect(await refusalOf('ledger_entries', changes, { database, ledgerDatabase })).toEqual(answer);
    }
  });

  test('a pay-in is created once and gets one final status: never FAILED then SUCCEEDED', async ({
    database,
    ledgerDatabase,
  }) => {
    const id = `pay_${hex(6)}`;
    const { statement, values } = insert('payins', payin({ id }));
    await sql(appSettings(database), statement, values);
    const created = { payin_id: id, from_status: null, to_status: 'CREATED' };
    const twice = { code: UNIQUE, constraint: 'uq_payin_status_history_payin_id_from_status' };
    for (const [changes, answer] of [
      [created, undefined],
      [created, twice],
      [{ payin_id: id, to_status: 'FAILED' }, undefined],
      [{ payin_id: id, to_status: 'FAILED' }, twice],
      [{ payin_id: id, to_status: 'SUCCEEDED' }, twice],
    ] as const) {
      expect(await refusalOf('payin_status_history', changes, { database, ledgerDatabase })).toEqual(answer);
    }
  });

  for (const [table, changes, constraint] of [
    ['payins', { payer_id: 'usr_unknown00000' }, 'fk_payins_payer_id'],
    ['payin_status_history', { payin_id: 'pay_unknown00000' }, 'fk_payin_status_history_payin_id'],
    ['ledger_entries', { event_id: `evt_${'0'.repeat(24)}` }, 'fk_ledger_entries_event_id'],
    ['ledger_postings', {}, 'fk_ledger_postings_entry_id'],
  ] as const) {
    test(`${table} refuses an unknown parent (${constraint})`, async ({ database, ledgerDatabase }) => {
      expect(await refusalOf(table, changes, { database, ledgerDatabase })).toEqual({ code: FOREIGN_KEY, constraint });
    });
  }

  for (const table of Object.keys(TABLES) as Table[]) {
    for (const column of Object.keys(TABLES[table]())) {
      if (column === 'from_status') continue; // NULL is the creation
      test(`${table}.${column} is required`, async ({ database, ledgerDatabase }) => {
        const answer = await refusalOf(table, { [column]: null }, { database, ledgerDatabase });
        expect(answer?.code).toBe(NOT_NULL);
      });
    }
  }
});
