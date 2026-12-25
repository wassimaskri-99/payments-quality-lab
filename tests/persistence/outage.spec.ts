import type { FastifyInstance } from 'fastify';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { appSettings } from '@support/database';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { expect, test } from '@support/persistence-test';
import { LANE } from '@support/ports';
import { signedInOn } from '@support/sessions';
import { TcpProxy } from '@support/tcp-proxy';
import { faults, resetWireMock, userCalls, WIREMOCK } from '@support/wiremock';

const payload = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada.lovelace@example.com' };
const QUERY_TIMEOUT_MS = 300;

// The real app, whose connections to PostgreSQL go through a proxy that the test breaks.
test.describe('Database outage (persistence)', () => {
  let app: FastifyInstance;
  let proxy: TcpProxy;
  let logs: string[];
  let admin: { cookie: string };

  test.beforeEach(async ({ database }) => {
    await resetWireMock();
    proxy = new TcpProxy(LANE.postgres);
    const { user, password } = appSettings(database);
    logs = [];
    app = buildApp(
      loadConfig({
        PERSISTENCE: 'postgres',
        DB_PORT: String(await proxy.start()),
        DB_NAME: database,
        DB_USER: user,
        DB_PASSWORD: password,
        DB_CONNECT_TIMEOUT_MS: '300',
        DB_QUERY_TIMEOUT_MS: String(QUERY_TIMEOUT_MS),
        MANGOPAY_BASE_URL: WIREMOCK,
        PROVIDER_TIMEOUT_MS: '2000',
        IDEMPOTENCY_WAIT_MS: '0',
        TEST_HOOKS: '1',
        TEST_SESSIONS: '1', // for the session
      }),
      { write: line => void logs.push(line) },
    );
    admin = await signedInOn(app, { role: 'admin' });
  });
  test.afterEach(async () => {
    await app.close();
    await proxy.stop();
  });

  const create = (key = newKey()) =>
    app.inject({ method: 'POST', url: '/users', headers: { 'idempotency-key': key }, payload });
  const expectStorageUnavailable = (res: { statusCode: number; json: () => { code: string } }) => {
    expect(res.statusCode).toBe(503);
    expect(validateAgainst('Error', res.json())).toEqual([]);
    expect(res.json().code).toBe('STORAGE_UNAVAILABLE');
  };

  test('database down: 503 STORAGE_UNAVAILABLE, /ready 503, /health 200, then everything works again', async () => {
    expect((await app.inject('/ready')).statusCode).toBe(200);
    proxy.down();

    expectStorageUnavailable(await create());
    expectStorageUnavailable(await app.inject({ url: '/users/usr_0123456789ab', headers: admin }));
    const ready = await app.inject('/ready');
    expect([ready.statusCode, ready.json()]).toEqual([503, { code: 'NOT_READY', message: 'Storage unreachable' }]);
    expect((await app.inject('/health')).statusCode).toBe(200);

    proxy.mode = 'up';
    expect((await app.inject('/ready')).statusCode).toBe(200);
    expect((await create()).statusCode).toBe(201);
  });

  test('silent database: the answer is a 503 in a bounded time, also from /ready', async () => {
    expect((await create()).statusCode).toBe(201); // a connection is open in the pool
    proxy.mode = 'silent';
    const start = Date.now();
    expectStorageUnavailable(await create());
    expect((await app.inject('/ready')).statusCode).toBe(503);
    expect(Date.now() - start).toBeLessThan(2 * (QUERY_TIMEOUT_MS + 250) + 1000);
  });

  test('database lost while Mangopay works: 503, then 409 with Retry-After until the lease is over', async () => {
    await faults.slow(400);
    const key = newKey();
    const call = create(key);
    await expect.poll(async () => (await userCalls()).length).toBe(1);
    proxy.down();
    expectStorageUnavailable(await call);

    proxy.mode = 'up';
    const retry = await create(key);
    expect(retry.statusCode).toBe(409);
    expect(validateAgainst('Error', retry.json())).toEqual([]);
    expect(retry.json().code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
    expect(Number(retry.headers['retry-after'])).toBeGreaterThan(0);
  });

  test('every failure is in the logs with its cause and request id, without email nor password', async ({
    database,
  }) => {
    proxy.down();
    const requestId = '7d1f0a52-7a55-4c0e-9d53-0a4f5c1f2b11';
    await app.inject({
      method: 'POST',
      url: '/users',
      headers: { 'idempotency-key': newKey(), 'x-request-id': requestId },
      payload,
    });
    const failure = logs.map(line => JSON.parse(line)).find(line => line.msg === 'request failed');
    expect(failure).toMatchObject({ requestId, code: 'STORAGE_UNAVAILABLE', details: { reason: expect.any(String) } });
    expect(logs.join('')).not.toContain(payload.email);
    expect(logs.join('')).not.toContain(appSettings(database).password);
  });
});
