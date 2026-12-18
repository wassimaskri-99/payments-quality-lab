import { randomBytes } from 'node:crypto';
import { appSettings, refusal, sql } from '@support/database';
import { expect, test } from '@support/persistence-test';

// The database refuses what the domain forbids, even if a bug let it through. Each CHECK / UNIQUE / PK has its
// refusal; the valid row of each table proves that only the changed field is refused.
const CHECK = '23514';
const UNIQUE = '23505';
const NOT_NULL = '23502';
type Row = Record<string, unknown>;

const insert = (table: string, row: Row) => ({
  statement: `INSERT INTO app.${table} (${Object.keys(row).join(', ')})
              VALUES (${Object.keys(row)
                .map((_, i) => `$${i + 1}`)
                .join(', ')})`,
  values: Object.values(row),
});

const payer = (changes: Row = {}): Row => {
  const unique = randomBytes(6).toString('hex');
  return {
    id: `usr_${unique}`,
    provider_user_id: `user_m_${unique}`,
    first_name: 'Ada',
    last_name: 'Lovelace',
    email: 'ada@example.com',
    created_at: new Date(),
    ...changes,
  };
};
const reservation = (changes: Row = {}): Row => ({
  key: `constraint-${randomBytes(8).toString('hex')}`,
  request_fingerprint: 'a'.repeat(64),
  status: 'in_progress',
  locked_until: new Date('2026-12-18T10:00:30Z'),
  expires_at: new Date('2026-12-19T10:00:00Z'),
  created_at: new Date('2026-12-18T10:00:00Z'),
  ...changes,
});
const response = (changes: Row = {}): Row =>
  reservation({ status: 'completed', locked_until: null, response_status: 201, response_body: '{}', ...changes });

const refused: [table: string, what: string, row: () => Row, constraint: string][] = [
  ['payers', 'an id without usr_', () => payer({ id: 'pay_0123456789ab' }), 'chk_payers_id'],
  ['payers', 'an id too long', () => payer({ id: 'usr_0123456789abc' }), 'chk_payers_id'],
  ['payers', 'an empty provider user', () => payer({ provider_user_id: '' }), 'chk_payers_provider_user_id'],
  ['payers', 'an empty first name', () => payer({ first_name: '' }), 'chk_payers_first_name'],
  ['payers', 'a first name of 101 characters', () => payer({ first_name: 'x'.repeat(101) }), 'chk_payers_first_name'],
  ['payers', 'an empty last name', () => payer({ last_name: '' }), 'chk_payers_last_name'],
  ['payers', 'a last name of 101 characters', () => payer({ last_name: 'x'.repeat(101) }), 'chk_payers_last_name'],
  ['payers', 'an email of 2 characters', () => payer({ email: '@b' }), 'chk_payers_email'],
  ['payers', 'an email of 255 characters', () => payer({ email: 'x'.repeat(255) }), 'chk_payers_email'],
  [
    'idempotency_keys',
    'a key of 15 characters',
    () => reservation({ key: 'k'.repeat(15) }),
    'chk_idempotency_keys_key',
  ],
  [
    'idempotency_keys',
    'a key of 65 characters',
    () => reservation({ key: 'k'.repeat(65) }),
    'chk_idempotency_keys_key',
  ],
  [
    'idempotency_keys',
    'a fingerprint that is not a SHA-256',
    () => reservation({ request_fingerprint: 'abc' }),
    'chk_idempotency_keys_request_fingerprint',
  ],
  [
    'idempotency_keys',
    'an HTTP status of 199',
    () => response({ response_status: 199 }),
    'chk_idempotency_keys_response_status',
  ],
  [
    'idempotency_keys',
    'an HTTP status of 600',
    () => response({ response_status: 600 }),
    'chk_idempotency_keys_response_status',
  ],
  [
    'idempotency_keys',
    'an expiry before the creation',
    () => reservation({ expires_at: new Date('2026-12-18T09:00:00Z') }),
    'chk_idempotency_keys_expires_at',
  ],
  [
    'idempotency_keys',
    'a reservation without a lease',
    () => reservation({ locked_until: null }),
    'chk_idempotency_keys_state',
  ],
  [
    'idempotency_keys',
    'a reservation with a response',
    () => reservation({ response_body: '{}' }),
    'chk_idempotency_keys_state',
  ],
  [
    'idempotency_keys',
    'a completed key without a response',
    () => response({ response_body: null }),
    'chk_idempotency_keys_state',
  ],
  [
    'idempotency_keys',
    'a completed key still locked',
    () => response({ locked_until: new Date() }),
    'chk_idempotency_keys_state',
  ],
];

test.describe('Database constraints (persistence)', () => {
  for (const [table, valid] of [
    ['payers', payer],
    ['payers', () => payer({ first_name: 'x'.repeat(100), last_name: 'y', email: 'x'.repeat(254) })],
    ['idempotency_keys', reservation],
    ['idempotency_keys', () => reservation({ key: randomBytes(8).toString('hex') })],
    ['idempotency_keys', response],
  ] as const) {
    test(`${table} accepts a valid row: ${valid.toString().slice(0, 60)}`, async ({ database }) => {
      const { statement, values } = insert(table, valid());
      await sql(appSettings(database), statement, values);
    });
  }

  for (const [table, what, row, constraint] of refused) {
    test(`${table} refuses ${what}`, async ({ database }) => {
      const { statement, values } = insert(table, row());
      expect(await refusal(appSettings(database), statement, values)).toEqual({ code: CHECK, constraint });
    });
  }

  test('idempotency_keys refuses an unknown status', async ({ database }) => {
    const { statement, values } = insert('idempotency_keys', reservation({ status: 'done' }));
    // two CHECKs refuse it (status and state): PostgreSQL names the first one in alphabetical order
    expect(await refusal(appSettings(database), statement, values)).toEqual({
      code: CHECK,
      constraint: 'chk_idempotency_keys_state',
    });
  });

  for (const [table, first, second, constraint] of [
    ['payers', () => payer(), (p: Row) => payer({ id: p['id'] }), 'pk_payers'],
    [
      'payers',
      () => payer(),
      (p: Row) => payer({ provider_user_id: p['provider_user_id'] }),
      'uq_payers_provider_user_id',
    ],
    ['idempotency_keys', () => reservation(), (r: Row) => reservation({ key: r['key'] }), 'pk_idempotency_keys'],
  ] as const) {
    test(`${table} refuses a duplicate (${constraint})`, async ({ database }) => {
      const row = first();
      const original = insert(table, row);
      await sql(appSettings(database), original.statement, original.values);
      const copy = insert(table, second(row));
      expect(await refusal(appSettings(database), copy.statement, copy.values)).toEqual({ code: UNIQUE, constraint });
    });
  }

  for (const [table, row, columns] of [
    ['payers', payer, ['id', 'provider_user_id', 'first_name', 'last_name', 'email', 'created_at']],
    ['idempotency_keys', reservation, ['key', 'request_fingerprint', 'status', 'expires_at', 'created_at']],
  ] as const) {
    for (const column of columns) {
      test(`${table}.${column} is required`, async ({ database }) => {
        const { statement, values } = insert(table, row({ [column]: null }));
        expect((await refusal(appSettings(database), statement, values))?.code).toBe(NOT_NULL);
      });
    }
  }
});
