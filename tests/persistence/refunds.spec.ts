import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { adminSettings, appSettings, refusal, sql } from '@support/database';
import { insert, type Row } from '@support/insert';
import { newKey } from '@support/keys';
import { newPaidPayin, refund } from '@support/payins';
import { expect, test } from '@support/persistence-test';
import { LANE } from '@support/ports';
import { ApiProcess } from '@support/service-process';
import { asAdmin } from '@support/sessions';
import { faults, refundCalls, refundsPath, resetWireMock, WIREMOCK } from '@support/wiremock';

const refundSettings = (database: string) => {
  const { user, password } = appSettings(database);
  return {
    PERSISTENCE: 'postgres',
    DB_PORT: String(LANE.postgres),
    DB_NAME: database,
    DB_USER: user,
    DB_PASSWORD: password,
    KAFKA_BROKERS: '',
    TEST_HOOKS: '1',
    MANGOPAY_BASE_URL: WIREMOCK,
    PROVIDER_TIMEOUT_MS: '1000',
    PROVIDER_MAX_ATTEMPTS: '1',
  };
};

// Between "stored" and "answered" (docs/adr/0015-refunds.md), with the real API process.
test.describe('A refund and the death of the API (persistence)', () => {
  let api: ApiProcess;
  let request: APIRequestContext;

  test.beforeEach(async ({ freshDatabase, playwright }) => {
    await resetWireMock();
    api = new ApiProcess(refundSettings(freshDatabase));
    await api.start();
    request = await playwright.request.newContext({ baseURL: api.url });
  });
  test.afterEach(async () => {
    await request.dispose();
    await api.stop();
  });

  test('killed while Mangopay works: one row CREATED, its amount reserved, the same key asks nothing', async ({
    freshDatabase,
  }) => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    const withKey = { ...headers, 'Idempotency-Key': newKey() };
    const Resource = { Id: `refund_m_${randomUUID()}`, Status: 'SUCCEEDED' };
    await faults.processedOnce(900, { StatusCode: '200', Resource }, refundsPath(payin.providerPayinId));
    const lost = refund(request, payin.id, 2000, withKey).catch(() => 'connection lost');
    await expect.poll(async () => (await refundCalls(payin.providerPayinId)).length).toBe(1);
    await api.stop('SIGKILL');
    expect(await lost).toBe('connection lost');
    const rows = () => sql(adminSettings(freshDatabase), 'SELECT status, provider_refund_id FROM app.refunds');
    expect(await rows()).toEqual([{ status: 'CREATED', provider_refund_id: null }]);

    await api.start();
    const again = (await asAdmin(request)).headers; // the first one is disabled: not in ADMIN_ACCOUNTS
    const replay = await refund(request, payin.id, 2000, { ...again, 'Idempotency-Key': withKey['Idempotency-Key'] });
    expect([replay.status(), (await replay.json()).status]).toEqual([201, 'CREATED']);
    expect((await refund(request, payin.id, 501, again)).status()).toBe(422);
    expect(await refundCalls(payin.providerPayinId)).toHaveLength(1);
    expect(await rows()).toHaveLength(1);
  });
});

test.describe('Constraints and rights of app.refunds (persistence)', () => {
  const NOW = new Date('2026-12-25T10:00:00Z');
  const unique = () => randomBytes(6).toString('hex');
  const write = (database: string, table: string, row: Row) => {
    const { statement, values } = insert(table, row);
    return refusal(appSettings(database), statement, values);
  };
  /** A valid refund, for a pay-in and an admin that exist. */
  const aRow = async (database: string, changes: Row = {}): Promise<Row> => {
    const id = unique();
    const password_hash = `scrypt:16384:8:5:${'A'.repeat(22)}:${'A'.repeat(43)}`;
    const parents: [string, Row][] = [
      [
        'payers',
        { id: `usr_${id}`, provider_user_id: id, first_name: 'A', last_name: 'B', email: 'a@b.co', created_at: NOW },
      ],
      ['accounts', { id: `acc_${id}`, email: `${id}@b.co`, password_hash, role: 'admin', created_at: NOW }],
      [
        'payins',
        {
          ...{ id: `pay_${id}`, payer_id: `usr_${id}`, provider_payin_id: id, amount_cents: 1, currency: 'EUR' },
          ...{ status: 'CREATED', return_url: 'http://a', redirect_url: 'http://a', created_at: NOW, updated_at: NOW },
        },
      ],
    ];
    for (const [table, row] of parents) expect(await write(database, table, row)).toBeUndefined();
    return {
      ...{ id: `ref_${id}`, payin_id: `pay_${id}`, amount_cents: 1, currency: 'EUR', status: 'CREATED' },
      ...{ request_key: newKey(), requested_by: `acc_${id}`, request_id: randomUUID() },
      ...{ created_at: NOW, updated_at: NOW },
      ...changes,
    };
  };

  for (const changes of [
    {},
    { status: 'SUCCEEDED', provider_refund_id: 'refund_m_ok' },
    { status: 'FAILED' }, // refused by Mangopay: no id, no code
    { status: 'FAILED', provider_refund_id: 'refund_m_failed', failure_code: '101101' },
  ]) {
    test(`accepts ${JSON.stringify(changes)}`, async ({ database }) => {
      expect(await write(database, 'refunds', await aRow(database, changes))).toBeUndefined();
    });
  }

  for (const [changes, constraint] of [
    [{ id: 'pay_0123456789ab' }, 'chk_refunds_id'],
    [{ amount_cents: 0 }, 'chk_refunds_amount_cents'],
    [{ amount_cents: 1_000_001 }, 'chk_refunds_amount_cents'],
    [{ currency: 'CHF' }, 'chk_refunds_currency'],
    [{ status: 'DONE' }, 'chk_refunds_status'],
    [{ failure_code: '101101' }, 'chk_refunds_failure_code'],
    [{ status: 'FAILED', failure_code: 'declined' }, 'chk_refunds_failure_code'],
    [{ status: 'SUCCEEDED' }, 'chk_refunds_provider_refund_id'],
    [{ provider_refund_id: '' }, 'chk_refunds_provider_refund_id'],
    [{ request_key: 'short' }, 'chk_refunds_request_key'],
    [{ updated_at: new Date('2026-12-25T09:59:59Z') }, 'chk_refunds_updated_at'],
  ] as const) {
    test(`refuses ${JSON.stringify(changes)}`, async ({ database }) => {
      const refused = await write(database, 'refunds', await aRow(database, changes));
      expect(refused).toEqual({ code: '23514', constraint });
    });
  }

  test('one row for each id, request key and refund of Mangopay', async ({ database }) => {
    const first = await aRow(database, { provider_refund_id: `refund_m_${unique()}` });
    await write(database, 'refunds', first);
    for (const [column, constraint] of [
      ['id', 'pk_refunds'],
      ['request_key', 'uq_refunds_request_key'],
      ['provider_refund_id', 'uq_refunds_provider_refund_id'],
    ] as const) {
      const second = await aRow(database, { [column]: first[column] });
      expect(await write(database, 'refunds', second)).toEqual({ code: '23505', constraint });
    }
  });

  test('refuses an unknown pay-in or admin', async ({ database }) => {
    for (const [column, value, constraint] of [
      ['payin_id', 'pay_unknown00000', 'fk_refunds_payin_id'],
      ['requested_by', 'acc_unknown00000', 'fk_refunds_requested_by'],
    ] as const) {
      const row = await aRow(database, { [column]: value });
      expect(await write(database, 'refunds', row)).toEqual({ code: '23503', constraint });
    }
  });

  for (const statement of [
    'DELETE FROM app.refunds',
    'UPDATE app.refunds SET amount_cents = 1',
    'UPDATE app.refunds SET requested_by = requested_by',
    'UPDATE app.refunds SET payin_id = payin_id',
  ]) {
    test(`role app is refused: ${statement}`, async ({ database }) => {
      expect((await refusal(appSettings(database), statement))?.code).toBe('42501');
    });
  }
});
