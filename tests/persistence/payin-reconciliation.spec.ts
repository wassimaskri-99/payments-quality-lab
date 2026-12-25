import type { APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { eventSchemaErrors, hookUrl } from '@support/events';
import { adminSettings, appSettings, sql } from '@support/database';
import { newKey } from '@support/keys';
import { aPayment, newPayin as newPayinOf, type PayinBody } from '@support/payins';
import { expect, test } from '@support/persistence-test';
import { LANE } from '@support/ports';
import { asNewUser, type SignedIn } from '@support/sessions';
import { ApiProcess } from '@support/service-process';
import { faults, payinCalls, payinIs, payinReads, PAYINS_PATH, resetWireMock, WIREMOCK } from '@support/wiremock';

const settings = (database: string) => {
  const { user, password } = appSettings(database);
  return {
    PERSISTENCE: 'postgres',
    DB_PORT: String(LANE.postgres),
    DB_NAME: database,
    DB_USER: user,
    DB_PASSWORD: password,
    KAFKA_BROKERS: '',
    LOG: 'on',
    TEST_HOOKS: '1',
    TEST_SESSIONS: '1', // for the sessions
    MANGOPAY_BASE_URL: WIREMOCK,
    PROVIDER_TIMEOUT_MS: '1000',
    PROVIDER_MAX_ATTEMPTS: '1',
    IDEMPOTENCY_WAIT_MS: '0',
    PAYIN_RECONCILE_INTERVAL_MS: '100',
  };
};

// Pay-ins whose result was never notified, or too early (docs/adr/0013-payin-reconciliation.md), with the real API process.
test.describe('Reconciliation of pay-ins (persistence)', () => {
  let api: ApiProcess;
  let request: APIRequestContext;
  let owners: Map<string, SignedIn>; // of each pay-in, to read it

  test.beforeEach(async ({ freshDatabase, playwright }) => {
    await resetWireMock();
    api = new ApiProcess(settings(freshDatabase));
    await api.start();
    request = await playwright.request.newContext({ baseURL: api.url });
    owners = new Map();
  });
  test.afterEach(async () => {
    await request.dispose();
    await api.stop();
  });

  const age = (database: string, payin: PayinBody, interval: string) =>
    sql(
      adminSettings(database),
      `UPDATE app.payins SET created_at = now() - $2::interval, updated_at = now() - $2::interval WHERE id = $1`,
      [payin.id, interval],
    );
  const read = async (id: string) => (await (await request.get(`/payins/${id}`, owners.get(id))).json()) as PayinBody;
  const newPayin = async () => {
    const { payin, owner } = await newPayinOf(request);
    owners.set(payin.id, owner);
    return payin;
  };
  const eventsOf = async (database: string, resourceId: string) =>
    (
      await sql<{ payload: { eventId: string; type: string; payin?: { status: string } } }>(
        adminSettings(database),
        'SELECT payload FROM app.outbox WHERE aggregate_id = $1 ORDER BY created_at, id',
        [resourceId],
      )
    ).map(row => row.payload);

  test('no notification: status, history and one event; a late notification adds its event, no second change', async ({
    freshDatabase,
  }) => {
    const payin = await newPayin();
    await payinIs(payin, { Status: 'SUCCEEDED' });
    await age(freshDatabase, payin, '21 min');
    await expect.poll(async () => (await read(payin.id)).status).toBe('SUCCEEDED');

    const history = () =>
      sql(
        adminSettings(freshDatabase),
        'SELECT from_status, to_status FROM app.payin_status_history WHERE payin_id = $1 ORDER BY id',
        [payin.id],
      );
    const changes = [
      { from_status: null, to_status: 'CREATED' },
      { from_status: 'CREATED', to_status: 'SUCCEEDED' },
    ];
    expect(await history()).toEqual(changes);
    const [event, ...others] = await eventsOf(freshDatabase, payin.providerPayinId);
    expect(others).toEqual([]);
    expect(eventSchemaErrors(event)).toEqual([]);
    expect(event).toMatchObject({ type: 'PAYIN_NORMAL_SUCCEEDED', payin: { status: 'SUCCEEDED' } });

    const late = { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: payin.providerPayinId, Date: 1_766_000_090 };
    expect((await request.get(hookUrl(late))).status()).toBe(200);
    expect(await history()).toEqual(changes);
    expect(await eventsOf(freshDatabase, payin.providerPayinId)).toHaveLength(2);
  });

  test('too young or older than 7 days: Mangopay is not asked, the old one is told in the logs', async ({
    freshDatabase,
  }) => {
    const [young, old] = [await newPayin(), await newPayin()];
    const control = await newPayin();
    for (const payin of [young, old, control]) await payinIs(payin, { Status: 'SUCCEEDED' });
    await age(freshDatabase, young, '19 min');
    await age(freshDatabase, old, '8 days');
    await age(freshDatabase, control, '6 days');
    await expect.poll(async () => (await read(control.id)).status).toBe('SUCCEEDED');
    await expect.poll(() => api.output).toContain('not read any more');
    expect([(await read(young.id)).status, (await read(old.id)).status]).toEqual(['CREATED', 'CREATED']);
    expect(await payinReads(old.providerPayinId)).toEqual([]);
  });

  test('two API instances at once: one change, one event', async ({ freshDatabase }) => {
    const payins = [await newPayin(), await newPayin(), await newPayin()];
    const second = buildApp(loadConfig({ ...settings(freshDatabase), LOG: 'off' }));
    await second.ready();
    for (const payin of payins) await payinIs(payin, { Status: 'SUCCEEDED' });
    for (const payin of payins) await age(freshDatabase, payin, '1 hour');
    for (const payin of payins) await expect.poll(async () => (await read(payin.id)).status).toBe('SUCCEEDED');
    await second.close();
    for (const payin of payins) expect(await eventsOf(freshDatabase, payin.providerPayinId)).toHaveLength(1);
  });

  test('SIGTERM while a pay-in is read at Mangopay: it is settled, then exit 0', async ({ freshDatabase }) => {
    const payin = await newPayin();
    await payinIs(payin, { Status: 'SUCCEEDED' }, 700); // the time to answer
    await age(freshDatabase, payin, '21 min');
    await expect.poll(async () => (await payinReads(payin.providerPayinId)).length).toBeGreaterThan(0);
    expect(await api.stop('SIGTERM')).toBe(0);
    expect(await sql(adminSettings(freshDatabase), 'SELECT status FROM app.payins')).toEqual([{ status: 'SUCCEEDED' }]);
    expect(await eventsOf(freshDatabase, payin.providerPayinId)).toHaveLength(1);
  });

  test('API killed after the answer of Mangopay, failure notified, same key sent again: FAILED at once', async ({
    freshDatabase,
  }) => {
    const owner = await asNewUser(request);
    const payment = aPayment(owner.payerId);
    const Resource = { Id: `payin_m_${randomUUID()}`, RedirectURL: 'https://pay.example.com/killed' };
    const headers = { ...owner.headers, 'Idempotency-Key': newKey() };
    await faults.processedOnce(900, { StatusCode: '200', Resource }, PAYINS_PATH);
    const lost = request.post('/payins', { headers, data: payment }).catch(() => 'connection lost');
    await expect.poll(async () => (await payinCalls()).length).toBe(1);
    await api.stop('SIGKILL');
    expect(await lost).toBe('connection lost');
    await api.start();

    const early = { providerPayinId: Resource.Id, amount: payment.amount };
    await payinIs(early, { Status: 'FAILED', ResultCode: '101109' });
    const notification = { EventType: 'PAYIN_NORMAL_FAILED', RessourceId: Resource.Id, Date: 1_766_000_090 };
    expect((await request.get(hookUrl(notification))).status()).toBe(200);

    // the lease of the dead process is over
    const over = "UPDATE app.idempotency_keys SET locked_until = now() - interval '1 s' WHERE status = 'in_progress'";
    await sql(adminSettings(freshDatabase), over);
    const retried = await request.post('/payins', { headers, data: payment });
    expect(retried.status(), await retried.text()).toBe(201);
    const { id } = (await retried.json()) as PayinBody;
    owners.set(id, owner);
    expect(await read(id)).toMatchObject({ status: 'FAILED', failureCode: '101109', providerPayinId: Resource.Id });
    const events = await eventsOf(freshDatabase, Resource.Id);
    expect(events.map(e => e.payin?.status)).toEqual([undefined, 'FAILED']);
  });
});
