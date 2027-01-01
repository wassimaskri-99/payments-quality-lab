import { ApiProcess } from '@support/service-process';
import { adminSettings, appSettings, sql } from '@support/database';
import { hookUrl } from '@support/events';
import { newKey } from '@support/keys';
import { newPayin } from '@support/payins';
import { expect, test } from '@support/persistence-test';
import { LANE } from '@support/ports';
import { signedInAt } from '@support/sessions';
import { rawConnection, unfinishedRequest } from '@support/unfinished-request';
import { faults, payinIs, resetWireMock, userCalls, WIREMOCK } from '@support/wiremock';

const payer = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' };

test.describe('API process and stored data (persistence)', () => {
  let api: ApiProcess;

  test.beforeEach(async ({ freshDatabase }) => {
    await resetWireMock();
    const { user, password } = appSettings(freshDatabase);
    api = new ApiProcess({
      PERSISTENCE: 'postgres',
      DB_PORT: String(LANE.postgres),
      DB_NAME: freshDatabase,
      DB_USER: user,
      DB_PASSWORD: password,
      KAFKA_BROKERS: '',
      TEST_HOOKS: '1',
      TEST_SESSIONS: '1', // for the sessions
      MANGOPAY_BASE_URL: WIREMOCK,
      PROVIDER_TIMEOUT_MS: '1000',
      PROVIDER_MAX_ATTEMPTS: '1',
      IDEMPOTENCY_LEASE_MS: '5000', // 5 provider calls of 1 s: the shortest one accepted
      IDEMPOTENCY_WAIT_MS: '0',
      IDEMPOTENCY_PURGE_INTERVAL_MS: '100',
      SHUTDOWN_REQUESTS_TIMEOUT_MS: '3000',
    });
    await api.start();
  });
  test.afterEach(async () => void (await api.stop()));

  const signedIn = (payerId: string) => signedInAt(api.url, { role: 'user', payerId });
  const create = (key: string) =>
    fetch(`${api.url}/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(payer),
    });

  test('a payment started before a restart gets its result after it, in the right row', async ({ playwright }) => {
    const request = await playwright.request.newContext({ baseURL: api.url });
    const { payin, owner } = await newPayin(request);
    expect(await api.stop()).toBe(0);
    await api.start();

    await payinIs(payin, { Status: 'FAILED', ResultCode: '101101' });
    const url = hookUrl({ EventType: 'PAYIN_NORMAL_FAILED', RessourceId: payin.providerPayinId, Date: 1_766_000_090 });
    expect((await request.get(url)).status()).toBe(200);
    const read = await (await request.get(`/payins/${payin.id}`, owner)).json();
    expect(read).toMatchObject({ ...payin, updatedAt: expect.any(String), status: 'FAILED', failureCode: '101101' });
    await request.dispose();
  });

  test('after a restart the payer is still there and the same key is still a replay', async () => {
    const key = newKey();
    const created = await (await create(key)).json();
    const headers = await signedIn(created.id);
    expect(await api.stop()).toBe(0);
    await api.start();

    expect(await (await fetch(`${api.url}/users/${created.id}`, { headers })).json()).toEqual(created);
    const replay = await create(key);
    expect([replay.status, replay.headers.get('idempotent-replayed')]).toEqual([201, 'true']);
    expect(await replay.json()).toEqual(created);
    expect(await userCalls()).toHaveLength(1);
  });

  test('SIGTERM during the Mangopay call: the request is answered and stored, then exit 0', async ({
    freshDatabase,
  }) => {
    await faults.slow(900);
    const running = create(newKey());
    await expect.poll(async () => (await userCalls()).length).toBe(1);
    expect(await api.stop('SIGTERM')).toBe(0);
    expect((await running).status).toBe(201);
    const db = adminSettings(freshDatabase);
    expect(await sql(db, 'SELECT count(*)::int AS n FROM app.payers')).toEqual([{ n: 1 }]);
    expect(await sql(db, 'SELECT status FROM app.idempotency_keys')).toEqual([{ status: 'completed' }]);
  });

  test('a request completed on an open connection during the stop reads PostgreSQL, then the process exits 0', async ({
    freshDatabase,
  }) => {
    const { id } = (await (await create(newKey())).json()) as { id: string };
    const session = await signedIn(id);
    const calls = (await userCalls()).length;
    await faults.slow(900);
    const running = create(newKey()); // keeps the API stopping for a while
    const late = await unfinishedRequest(api.url, `/users/${id}`, session);
    await expect.poll(async () => (await userCalls()).length).toBe(calls + 1);
    const stopped = api.stop('SIGTERM');
    await expect
      .poll(() =>
        fetch(api.url).then(
          () => 'open',
          () => 'refused',
        ),
      )
      .toBe('refused');

    const answer = await late.complete();
    expect([answer.status, (JSON.parse(answer.body) as { id: string }).id]).toEqual([200, id]);
    expect(answer.headers).toMatch(/^x-request-id: [0-9a-f-]{36}$/im);
    expect(answer.headers).toMatch(/^connection: close$/im);
    expect((await running).status).toBe(201);
    expect(await stopped).toBe(0);
    expect(await sql(adminSettings(freshDatabase), 'SELECT count(*)::int AS n FROM app.payers')).toEqual([{ n: 2 }]);
  });

  test('a request completed after every other one during the stop still finds the storage open', async () => {
    const { id } = (await (await create(newKey())).json()) as { id: string };
    const late = await unfinishedRequest(api.url, `/users/${id}`, await signedIn(id));
    const stopped = api.stop('SIGTERM');
    await expect
      .poll(() =>
        fetch(api.url).then(
          () => 'open',
          () => 'refused',
        ),
      )
      .toBe('refused');
    await new Promise(resolve => setTimeout(resolve, 300)); // time for a storage closed too early to be closed
    expect((await late.complete()).status).toBe(200);
    expect(await stopped).toBe(0);
  });

  test('SIGTERM with a request that never ends: cut at the deadline, connections to PostgreSQL closed, exit 0', async ({
    freshDatabase,
  }) => {
    await rawConnection(api.url, 'POST /users HTTP/1.1\r\nHost: api\r\nContent-Length: 100\r\n\r\n{');
    expect(await api.stop('SIGTERM')).toBe(0);
    const open = "SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND application_name = 'payments-api'";
    await expect.poll(() => sql(adminSettings('postgres'), open, [freshDatabase])).toEqual([]);
  });

  test('SIGTERM with open connections: exit code 0 and no connection left', async ({ freshDatabase }) => {
    await create(newKey());
    const connections = () =>
      sql<{ n: number }>(
        adminSettings('postgres'),
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND application_name = 'payments-api'",
        [freshDatabase],
      );
    expect((await connections())[0]!.n).toBeGreaterThan(0);
    expect(await api.stop('SIGTERM')).toBe(0);
    await expect.poll(async () => (await connections())[0]!.n).toBe(0);
  });

  test('process killed during the Mangopay call: 409 while the lease runs, then the key is taken over', async ({
    freshDatabase,
  }) => {
    await faults.slow(900);
    const key = newKey();
    const lost = create(key).catch(() => 'connection lost');
    await expect.poll(async () => (await userCalls()).length).toBe(1);
    await api.stop('SIGKILL');
    expect(await lost).toBe('connection lost');
    expect(await sql(adminSettings(freshDatabase), 'SELECT status FROM app.idempotency_keys')).toEqual([
      { status: 'in_progress' },
    ]);

    await resetWireMock();
    // the lease of the dead process: an hour, then over, so the test does not depend on the speed of the restart
    await sql(adminSettings(freshDatabase), "UPDATE app.idempotency_keys SET locked_until = now() + interval '1 h'");
    await api.start();
    const tooEarly = await create(key);
    expect(tooEarly.status).toBe(409);
    expect(Number(tooEarly.headers.get('retry-after'))).toBeGreaterThan(0);

    await sql(adminSettings(freshDatabase), "UPDATE app.idempotency_keys SET locked_until = now() - interval '1 s'");
    expect((await create(key)).status).toBe(201);
    expect(await sql(adminSettings(freshDatabase), 'SELECT count(*)::int AS n FROM app.payers')).toEqual([{ n: 1 }]);
  });

  test('the running API purges expired keys by itself', async ({ freshDatabase }) => {
    await create(newKey());
    const db = adminSettings(freshDatabase);
    await sql(
      db,
      "UPDATE app.idempotency_keys SET created_at = now() - interval '2 d', expires_at = now() - interval '1 d'",
    );
    await expect
      .poll(async () => (await sql<{ n: number }>(db, 'SELECT count(*)::int AS n FROM app.idempotency_keys'))[0]!.n)
      .toBe(0);
    expect(await sql(db, 'SELECT count(*)::int AS n FROM app.payers')).toEqual([{ n: 1 }]);
  });
});
