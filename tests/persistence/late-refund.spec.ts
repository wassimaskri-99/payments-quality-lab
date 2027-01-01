import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { APIRequestContext } from '@playwright/test';
import { ProcessPaymentEvent } from '@ledger-worker/application/use-cases/process-payment-event';
import { AjvEventValidator } from '@ledger-worker/infrastructure/ajv-event-validator';
import { PrometheusMetrics } from '@ledger-worker/infrastructure/prometheus-metrics';
import { PostgresLedgerRepository } from '@ledger-worker/infrastructure/persistence/postgres/postgres-ledger-repository';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { adminSettings, appSettings, ledgerAppSettings, sql } from '@support/database';
import { hookUrl } from '@support/events';
import { newPaidPayin, refund } from '@support/payins';
import { expect, test } from '@support/persistence-test';
import { LANE } from '@support/ports';
import { ApiProcess } from '@support/service-process';
import { asAdmin } from '@support/sessions';
import { faults, refundCalls, refundIs, refundsPath, resetWireMock, WIREMOCK } from '@support/wiremock';

// Mangopay has made a refund and we never stored its id: its notification is all that is left once 23 hours have passed
// (docs/adr/0015-refunds.md). Two instances of the API on one PostgreSQL; WireMock says what Mangopay shows.
const settings = (database: string) => {
  const { user, password } = appSettings(database);
  return {
    PERSISTENCE: 'postgres',
    DB_PORT: String(LANE.postgres),
    DB_NAME: database,
    DB_USER: user,
    DB_PASSWORD: password,
    KAFKA_BROKERS: '',
    TEST_HOOKS: '1',
    TEST_SESSIONS: '1',
    MANGOPAY_BASE_URL: WIREMOCK,
    PROVIDER_TIMEOUT_MS: '2000',
    PROVIDER_MAX_ATTEMPTS: '1',
    PAYIN_RECONCILE_INTERVAL_MS: '100',
  };
};
const SUCCEEDED = 'PAYIN_REFUND_SUCCEEDED';
const BEFORE_OUR_ID_WAS_IN_IT = 'payments-quality-lab';

test.describe('A refund notified after everybody stopped asking (persistence)', () => {
  let api: ApiProcess;
  let request: APIRequestContext;
  let database: string;
  let stop: () => Promise<unknown>;
  /** The same notification or others, each one to an instance then to the other. */
  let notifyAll: (notifications: readonly { id: string; date?: number }[]) => Promise<number[]>;

  test.beforeEach(async ({ freshDatabase, playwright }) => {
    await resetWireMock();
    database = freshDatabase;
    api = new ApiProcess({ ...settings(database), LOG: 'on' });
    await api.start();
    const second = buildApp(loadConfig({ ...settings(database), LOG: 'off' }));
    const urls = [api.url, await second.listen({ port: 0, host: '127.0.0.1' })] as const;
    request = await playwright.request.newContext({ baseURL: api.url });
    notifyAll = notifications =>
      Promise.all(
        notifications.map(async ({ id, date = 1_766_000_000 }, i) => {
          const path = hookUrl({ EventType: SUCCEEDED, RessourceId: id, Date: date });
          return (await fetch(urls[i % 2]! + path)).status;
        }),
      );
    stop = () => Promise.all([request.dispose(), second.close(), api.stop()]);
  });
  test.afterEach(() => stop());

  const rows = () =>
    sql<{ status: string; provider: string | null }>(
      adminSettings(database),
      'SELECT status, provider_refund_id AS provider FROM app.refunds ORDER BY created_at, id',
    );
  const events = (id: string) =>
    sql<{ aggregate_id: string; payload: { refund?: object } }>(
      adminSettings(database),
      'SELECT aggregate_id, payload FROM app.outbox WHERE aggregate_id = $1',
      [id],
    );
  const receipts = async (id: string) =>
    (await sql(adminSettings(database), 'SELECT 1 FROM app.webhook_receipts WHERE resource_id = $1', [id])).length;
  const oneDayLater = () =>
    sql(
      adminSettings(database),
      "UPDATE app.refunds SET created_at = created_at - interval '1 day', updated_at = created_at - interval '1 day'",
    );
  /** Refunds of 10.00 on one pay-in whose answers are lost, then a day without the API. */
  const lostRefunds = async (count = 1) => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    await faults.alwaysAnswers('{}', refundsPath(payin.providerPayinId));
    for (let i = 0; i < count; i++) expect((await refund(request, payin.id, 1000, headers)).status()).toBe(201);
    const sent = await refundCalls(payin.providerPayinId);
    const tags = sent.map(({ body }) => (JSON.parse(body) as { Tag: string }).Tag);
    await oneDayLater();
    const shows = (providerRefundId: string, Tag: string) =>
      refundIs({ providerRefundId, amount: { value: 1000, currency: 'EUR' } }, payin, { Status: 'SUCCEEDED', Tag });
    return { payin, headers, tags, shows };
  };
  const newId = () => `refund_m_${randomUUID()}`;

  test('the API killed before it stored the id, up again after 24 hours: one result, one event, one debit', async ({
    freshLedger,
  }) => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    const Resource = { Id: newId(), Status: 'SUCCEEDED' };
    await faults.processedOnce(1500, { StatusCode: '200', Resource }, refundsPath(payin.providerPayinId));
    const answer = refund(request, payin.id, 1000, headers).catch(() => 'connection lost');
    await expect.poll(async () => (await refundCalls(payin.providerPayinId)).length).toBe(1);
    await api.stop('SIGKILL');
    expect(await answer).toBe('connection lost');
    await oneDayLater();
    await api.start();
    expect(await rows()).toEqual([{ status: 'CREATED', provider: null }]);

    const [call] = await refundCalls(payin.providerPayinId);
    const { Tag } = JSON.parse(call!.body) as { Tag: string };
    const providerRefundId = Resource.Id;
    await refundIs({ providerRefundId, amount: { value: 1000, currency: 'EUR' } }, payin, { Status: 'SUCCEEDED', Tag });
    const ten = Array.from({ length: 10 }, (_, i) => ({ id: providerRefundId, date: 1_766_000_000 + (i % 3) }));
    expect(await notifyAll(ten)).toEqual(Array<number>(10).fill(200));
    expect(await rows()).toEqual([{ status: 'SUCCEEDED', provider: providerRefundId }]);
    const left = await events(providerRefundId);
    expect(left).toMatchObject([
      { payload: { type: SUCCEEDED, payin: { payinId: payin.id }, refund: { amount: {} } } },
    ]);
    expect(await refundCalls(payin.providerPayinId)).toHaveLength(1); // never a second refund

    const ledger = new PostgresLedgerRepository(
      { ...ledgerAppSettings(freshLedger), timeoutMs: 5000 },
      () => undefined,
    );
    const schema = JSON.parse(readFileSync('contracts/events/payment-event.schema.json', 'utf8')) as object;
    const refused: string[] = [];
    const worker = new ProcessPaymentEvent({
      ledger,
      validator: new AjvEventValidator(schema),
      deadLetters: { send: (_message, reason) => Promise.resolve(void refused.push(reason)) },
      metrics: new PrometheusMetrics(),
      clock: { now: () => new Date() },
    });
    for (const [i, { aggregate_id: key, payload }] of [...left, ...left].entries()) {
      await worker.execute({ key, value: JSON.stringify(payload), partition: 0, offset: String(i) });
    }
    await ledger.close();
    expect(refused).toEqual([]);
    const debits = "SELECT amount_cents::int AS cents FROM app.ledger_entries WHERE direction = 'debit'";
    expect(await sql(adminSettings(freshLedger), debits)).toEqual([{ cents: 1000 }]);
  });

  test('two refunds of the same amount, both notified at once to two instances: each one gets its own id', async () => {
    const { tags, shows } = await lostRefunds(2);
    const ids = [newId(), newId()] as const;
    // the second refund of ours is the first one of Mangopay
    await shows(ids[0], tags[1]!);
    await shows(ids[1], tags[0]!);
    expect(await notifyAll([ids[0], ids[1], ids[1], ids[0]].map(id => ({ id })))).toEqual([200, 200, 200, 200]);
    const ours = await sql<{ id: string; provider: string }>(
      adminSettings(database),
      "SELECT id, provider_refund_id AS provider FROM app.refunds WHERE status = 'SUCCEEDED'",
    );
    const tagOf = Object.fromEntries(ours.map(({ id, provider }) => [provider, `payments-quality-lab ${id}`]));
    expect(tagOf).toEqual({ [ids[0]]: tags[1], [ids[1]]: tags[0] });
    for (const id of ids) expect(await events(id)).toHaveLength(1);
  });

  test('one refund left, two of Mangopay that could be it, at once to two instances: only one takes it', async () => {
    const { shows } = await lostRefunds();
    const ids = [newId(), newId()];
    for (const id of ids) await shows(id, BEFORE_OUR_ID_WAS_IN_IT);
    expect(await notifyAll(ids.map(id => ({ id })))).toEqual([200, 200]);
    const [row, ...others] = await rows();
    expect(others).toEqual([]);
    expect(row!.status).toBe('SUCCEEDED');
    expect(ids).toContain(row!.provider);
    const all = (await Promise.all(ids.map(events))).flat();
    expect(
      all.map(({ aggregate_id, payload }) => [aggregate_id === row!.provider, 'refund' in payload]).sort(),
    ).toEqual([
      [false, false],
      [true, true],
    ]);
  });

  test('two of ours could be it: none changes, their amount stays reserved, the logs name them without personal data', async () => {
    const { payin, headers, shows } = await lostRefunds(2);
    const id = newId();
    await shows(id, BEFORE_OUR_ID_WAS_IN_IT);
    expect(await notifyAll([{ id }])).toEqual([200]); // to the instance whose logs we read
    expect(await notifyAll([{ id }, { id }, { id }])).toEqual([200, 200, 200]);
    const told = () => api.output.split('\n').filter(line => line.includes('an admin must compare them in Mangopay'));
    await expect.poll(told).toHaveLength(1);
    const ours = await sql<{ id: string }>(
      adminSettings(database),
      'SELECT id FROM app.refunds ORDER BY created_at, id',
    );
    const line = JSON.parse(told()[0]!) as Record<string, unknown>;
    expect(line).toMatchObject({ type: SUCCEEDED, resourceId: id, refundIds: ours.map(row => row.id) });
    const usual = ['hostname', 'level', 'msg', 'pid', 'time'];
    expect(Object.keys(line).sort()).toEqual([...usual, 'refundIds', 'requestId', 'resourceId', 'type'].sort());
    expect(await rows()).toEqual([
      { status: 'CREATED', provider: null },
      { status: 'CREATED', provider: null },
    ]);
    expect(await receipts(id)).toBe(1);
    expect((await refund(request, payin.id, 501, headers)).status()).toBe(422);
    const dashboard = (await (await request.get('/admin/dashboard', { headers })).json()) as { alerts: string[] };
    expect(dashboard.alerts).toContain('REFUNDS_WITHOUT_RESULT');
  });

  test('its event cannot be stored: nor its result, nor its receipt; notified again, all three are', async () => {
    const { tags, shows } = await lostRefunds();
    const id = newId();
    await shows(id, tags[0]!);
    await sql(adminSettings(database), 'REVOKE INSERT ON app.outbox FROM payments_app');
    expect((await notifyAll([{ id }]))[0]).toBeGreaterThanOrEqual(500);
    expect([await rows(), await receipts(id)]).toEqual([[{ status: 'CREATED', provider: null }], 0]);
    await sql(adminSettings(database), 'GRANT INSERT ON app.outbox TO payments_app');
    expect(await notifyAll([{ id }])).toEqual([200]);
    expect([await rows(), await receipts(id)]).toEqual([[{ status: 'SUCCEEDED', provider: id }], 1]);
    expect(await events(id)).toHaveLength(1);
  });

  test('notified while the request of the admin still waits for Mangopay: the admin gets the result, one event', async () => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    const Resource = { Id: newId(), Status: 'SUCCEEDED' };
    await faults.processedOnce(1500, { StatusCode: '200', Resource }, refundsPath(payin.providerPayinId));
    const answer = refund(request, payin.id, 1000, headers);
    await expect.poll(async () => (await refundCalls(payin.providerPayinId)).length).toBe(1);
    const { Tag } = JSON.parse((await refundCalls(payin.providerPayinId))[0]!.body) as { Tag: string };
    const told = { providerRefundId: Resource.Id, amount: { value: 1000, currency: 'EUR' } };
    await refundIs(told, payin, { Status: 'SUCCEEDED', Tag });
    expect(await notifyAll([{ id: Resource.Id }])).toEqual([200]);
    expect(await rows()).toEqual([{ status: 'SUCCEEDED', provider: Resource.Id }]);
    expect(await (await answer).json()).toMatchObject({ status: 'SUCCEEDED', providerRefundId: Resource.Id });
    expect(await events(Resource.Id)).toHaveLength(1);
  });
});
