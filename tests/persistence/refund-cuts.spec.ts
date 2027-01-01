import type { APIRequestContext } from '@playwright/test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { adminSettings, appSettings, sql } from '@support/database';
import { newKey } from '@support/keys';
import { newPaidPayin, refund } from '@support/payins';
import { expect, test } from '@support/persistence-test';
import { LANE } from '@support/ports';
import { ApiProcess } from '@support/service-process';
import { asAdmin } from '@support/sessions';
import { TcpProxy } from '@support/tcp-proxy';
import { faults, refundCalls, refundsPath, resetWireMock, WIREMOCK } from '@support/wiremock';

// The cuts of docs/adr/0015-refunds.md that refunds.spec.ts does not make: before step 1 is stored, between steps 1 and 2,
// between Mangopay's answer and step 3; and two instances asked at the same moment.
const settings = (database: string, changes: Record<string, string> = {}) => {
  const { user, password } = appSettings(database);
  return {
    PERSISTENCE: 'postgres',
    DB_PORT: String(LANE.postgres),
    DB_NAME: database,
    DB_USER: user,
    DB_PASSWORD: password,
    DB_CONNECT_TIMEOUT_MS: '300',
    KAFKA_BROKERS: '',
    TEST_HOOKS: '1',
    TEST_SESSIONS: '1',
    MANGOPAY_BASE_URL: WIREMOCK,
    PROVIDER_TIMEOUT_MS: '2000',
    PROVIDER_MAX_ATTEMPTS: '1',
    PAYIN_RECONCILE_INTERVAL_MS: '100',
    LOG: 'off',
    ...changes,
  };
};
const rows = (database: string) =>
  sql<{ status: string; amount_cents: number; known: boolean }>(
    adminSettings(database),
    'SELECT status, amount_cents::int, provider_refund_id IS NOT NULL AS known FROM app.refunds ORDER BY created_at, id',
  );
const age = (database: string, interval: string) =>
  sql(
    adminSettings(database),
    'UPDATE app.refunds SET created_at = now() - $1::interval, updated_at = now() - $1::interval',
    [interval],
  );
const refundEvents = async (database: string) =>
  (
    await sql<{ event_type: string }>(
      adminSettings(database),
      "SELECT event_type FROM app.outbox WHERE event_type LIKE 'PAYIN_REFUND_%'",
    )
  ).map(row => row.event_type);

test.describe('A refund and the cuts between its steps (persistence)', () => {
  let database: TcpProxy;
  let mangopay: TcpProxy;
  const apps: FastifyInstance[] = [];
  const contexts: APIRequestContext[] = [];

  test.beforeEach(async () => {
    await resetWireMock();
    database = new TcpProxy(LANE.postgres);
    mangopay = new TcpProxy(LANE.wiremock);
  });
  test.afterEach(async () => {
    for (const context of contexts.splice(0)) await context.dispose();
    for (const app of apps.splice(0)) await app.close();
    await Promise.all([database.stop(), mangopay.stop()]);
  });

  interface Playwright {
    readonly request: { newContext(options: { baseURL: string }): Promise<APIRequestContext> };
  }
  const at = async (playwright: Playwright, baseURL: string) => {
    const context = await playwright.request.newContext({ baseURL });
    contexts.push(context);
    return context;
  };
  /** An instance of the API in this process. */
  const anInstance = async (playwright: Playwright, env: Record<string, string>) => {
    const app = buildApp(loadConfig(env));
    apps.push(app);
    return at(playwright, await app.listen({ port: 0, host: '127.0.0.1' }));
  };

  test('database lost before step 1: 503, Mangopay is not asked, and the same key works later', async ({
    freshDatabase,
    playwright,
  }) => {
    const request = await anInstance(playwright, settings(freshDatabase, { DB_PORT: String(await database.start()) }));
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    const withKey = { ...headers, 'Idempotency-Key': newKey() };
    database.down();
    const refused = await refund(request, payin.id, 1000, withKey);
    expect([refused.status(), (await refused.json()).code]).toEqual([503, 'STORAGE_UNAVAILABLE']);
    database.mode = 'up';
    expect(await refundCalls(payin.providerPayinId)).toHaveLength(0);
    expect(await rows(freshDatabase)).toEqual([]);
    const made = await refund(request, payin.id, 1000, withKey);
    expect([made.status(), (await made.json()).status]).toEqual([201, 'SUCCEEDED']);
    expect(await refundCalls(payin.providerPayinId)).toHaveLength(1);
  });

  test('killed between steps 1 and 2: Mangopay never heard of it, it is asked for the first time after 5 minutes', async ({
    freshDatabase,
    playwright,
  }) => {
    const env = { MANGOPAY_BASE_URL: `http://127.0.0.1:${await mangopay.start()}` };
    const api = new ApiProcess(settings(freshDatabase, env));
    await api.start();
    try {
      const request = await at(playwright, api.url);
      const { payin } = await newPaidPayin(request);
      const { headers } = await asAdmin(request);
      mangopay.mode = 'silent'; // nothing leaves the API any more
      const lost = refund(request, payin.id, 1000, headers).catch(() => 'connection lost');
      await expect.poll(() => rows(freshDatabase)).toHaveLength(1);
      await api.stop('SIGKILL');
      expect(await lost).toBe('connection lost');
      expect(await refundCalls(payin.providerPayinId)).toHaveLength(0);
      expect(await rows(freshDatabase)).toEqual([{ status: 'CREATED', amount_cents: 1000, known: false }]);

      mangopay.mode = 'up';
      await api.start();
      await age(freshDatabase, '6 min');
      const done = [{ status: 'SUCCEEDED', amount_cents: 1000, known: true }];
      await expect.poll(() => rows(freshDatabase)).toEqual(done);
      expect(await refundCalls(payin.providerPayinId)).toHaveLength(1);
      expect(await refundEvents(freshDatabase)).toEqual(['PAYIN_REFUND_SUCCEEDED']);
    } finally {
      await api.stop();
    }
  });

  test('database lost between the answer of Mangopay and step 3: CREATED, reserved, then found again, one refund', async ({
    freshDatabase,
    playwright,
  }) => {
    const request = await anInstance(playwright, settings(freshDatabase, { DB_PORT: String(await database.start()) }));
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    const withKey = { ...headers, 'Idempotency-Key': newKey() };
    const Resource = { Id: `refund_m_${newKey()}`, Status: 'SUCCEEDED' };
    await faults.processedOnce(500, { StatusCode: '200', Resource }, refundsPath(payin.providerPayinId));
    const answer = refund(request, payin.id, 2000, withKey);
    await expect.poll(async () => (await refundCalls(payin.providerPayinId)).length).toBe(1);
    database.down();
    const told = await answer;
    expect([told.status(), (await told.json()).status]).toEqual([201, 'CREATED']);

    database.mode = 'up';
    expect(await rows(freshDatabase)).toEqual([{ status: 'CREATED', amount_cents: 2000, known: false }]);
    expect((await refund(request, payin.id, 501, headers)).status()).toBe(422);
    await age(freshDatabase, '6 min');
    const done = [{ status: 'SUCCEEDED', amount_cents: 2000, known: true }];
    await expect.poll(() => rows(freshDatabase)).toEqual(done);
    const replay = await (await refund(request, payin.id, 2000, withKey)).json();
    expect(replay).toMatchObject({ status: 'SUCCEEDED', providerRefundId: Resource.Id });
    const keys = (await refundCalls(payin.providerPayinId)).map(call => call.headers['Idempotency-Key']);
    expect(new Set(keys).size).toBe(1);
    expect(await refundEvents(freshDatabase)).toEqual(['PAYIN_REFUND_SUCCEEDED']);
  });

  test('two instances at the same moment: one key is one refund, 20 keys never give back more than the pay-in', async ({
    freshDatabase,
    playwright,
  }) => {
    const both = [
      await anInstance(playwright, settings(freshDatabase)),
      await anInstance(playwright, settings(freshDatabase)),
    ] as const;
    const { headers } = await asAdmin(both[0]);
    const onBoth = (times: number, payinId: string, cents: number, more = {}) =>
      Promise.all(
        Array.from({ length: times }, (_, i) => refund(both[i % 2]!, payinId, cents, { ...headers, ...more })),
      );
    const { payin: once } = await newPaidPayin(both[0]);
    const same = await onBoth(10, once.id, 1000, { 'Idempotency-Key': newKey() });
    expect(same.map(res => res.status())).toEqual(Array<number>(10).fill(201));
    expect(new Set(await Promise.all(same.map(async res => (await res.json()).id))).size).toBe(1);
    expect(await refundCalls(once.providerPayinId)).toHaveLength(1);

    const { payin: many } = await newPaidPayin(both[0]);
    const statuses = (await onBoth(20, many.id, 200)).map(res => res.status());
    expect([statuses.filter(s => s === 201).length, statuses.filter(s => s === 422).length]).toEqual([12, 8]);
    expect(await refundCalls(many.providerPayinId)).toHaveLength(12);
  });

  test('after 23 hours without a result: the admin who presses again asks nothing, and the dashboard says it', async ({
    freshDatabase,
    playwright,
  }) => {
    const request = await anInstance(playwright, settings(freshDatabase));
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    const withKey = { ...headers, 'Idempotency-Key': newKey() };
    await faults.always(503, refundsPath(payin.providerPayinId));
    expect(await (await refund(request, payin.id, 1000, withKey)).json()).toMatchObject({ status: 'CREATED' });
    await age(freshDatabase, '24 h 1 min'); // Mangopay has forgotten the key
    await resetWireMock();
    const again = await refund(request, payin.id, 1000, withKey);
    expect([again.headers()['idempotent-replayed'], (await again.json()).status]).toEqual(['true', 'CREATED']);
    const dashboard = await (await request.get('/admin/dashboard', { headers })).json();
    expect(dashboard.alerts).toContain('REFUNDS_WITHOUT_RESULT');
    expect(await refundCalls(payin.providerPayinId)).toHaveLength(0);
    expect(await rows(freshDatabase)).toEqual([{ status: 'CREATED', amount_cents: 1000, known: false }]);
  });
});
