import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { expect, test } from '@playwright/test';
import Fastify from 'fastify';
import type { Figures } from '@payments-api/application/ports/dashboard-figures';
import { ReadDashboard } from '@payments-api/application/use-cases/read-dashboard';
import { WatchDashboard } from '@payments-api/application/use-cases/watch-dashboard';
import { settlePayin } from '@payments-api/domain/payin/payin';
import { acknowledgeRefund } from '@payments-api/domain/refund/refund';
import { MeteredUnitOfWork } from '@payments-api/infrastructure/metrics/metered-unit-of-work';
import { registerRequestMetrics } from '@payments-api/interface/http/request-metrics';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { aContext, anEvent, aPayin } from '@support/payment-events';
import { aPayer } from '@support/suites/payer-repository.suite';
import { aRefund } from '@support/suites/refund-repository.suite';
import { anAdmin } from '@support/suites/session-storage.suite';
import { context, fixedClock, inMemoryStores, RecordingMetrics } from './fakes';

const START = new Date('2026-12-25T10:00:00.000Z');
const later = (seconds: number) => new Date(START.getTime() + seconds * 1000);

test.describe('What is stored is counted (unit)', () => {
  async function setUp() {
    const metrics = new RecordingMetrics();
    const { payers, unitOfWork } = inMemoryStores();
    const payer = await payers.save(aPayer());
    const payin = aPayin(payer.id, START);
    return { metrics, payin, unitOfWork: new MeteredUnitOfWork(unitOfWork, metrics) };
  }
  const paid = ({ payin }: Awaited<ReturnType<typeof setUp>>) => settlePayin(payin, { status: 'SUCCEEDED' }, later(90));

  test('a pay-in and its end, each one once: neither the creation sent again, nor the end that comes second', async () => {
    const world = await setUp();
    const { metrics, payin, unitOfWork } = world;
    await unitOfWork.run(({ payins }) => payins.create(payin, aContext()));
    const again = { ...payin, id: aPayin(payin.payerId).id };
    await unitOfWork.run(({ payins }) => payins.create(again, aContext()));
    for (let i = 0; i < 2; i++) await unitOfWork.run(s => s.payins.changeStatus(paid(world), 'CREATED', aContext()));
    expect(metrics.recorded).toEqual([
      { name: 'payins_total', value: 1, labels: { status: 'CREATED' } },
      { name: 'payins_total', value: 1, labels: { status: 'SUCCEEDED' } },
      { name: 'payin_settlement_seconds', value: 90, labels: { status: 'SUCCEEDED' } },
    ]);
  });

  test('undone: nothing is counted', async () => {
    const { metrics, payin, unitOfWork } = await setUp();
    const cut = unitOfWork.run(async ({ payins }) => {
      await payins.create(payin, aContext());
      throw new Error('cut');
    });
    await expect(cut).rejects.toThrow('cut');
    expect(metrics.recorded).toEqual([]);
  });

  test('a refund: when it is stored and when it ends, not when Mangopay gives it an id', async () => {
    const world = await setUp();
    const { metrics, payin, unitOfWork } = world;
    await unitOfWork.run(async ({ payins }) => {
      await payins.create(payin, aContext());
      await payins.changeStatus(paid(world), 'CREATED', aContext());
    });
    const refund = aRefund(payin, anAdmin(), { createdAt: later(100) });
    const known = acknowledgeRefund(refund, { providerRefundId: 'refund_m_1' }, later(101));
    const given = { providerRefundId: 'refund_m_1', result: { status: 'SUCCEEDED' } } as const;
    metrics.recorded.length = 0;
    await unitOfWork.run(({ refunds }) => refunds.create(refund));
    await unitOfWork.run(({ refunds }) => refunds.update(known));
    for (let i = 0; i < 2; i++)
      await unitOfWork.run(({ refunds }) => refunds.update(acknowledgeRefund(known, given, later(102))));
    expect(metrics.recorded.map(({ name, labels }) => [name, labels])).toEqual([
      ['refunds_total', { status: 'CREATED' }],
      ['refunds_total', { status: 'SUCCEEDED' }],
    ]);
  });

  test('a notification sent twice, by its type; a type that is not in the catalogue never becomes a label', async () => {
    const { metrics, unitOfWork } = await setUp();
    const unknown = { ...anEvent(), eventId: 'evt_other', type: 'ANYTHING_FROM_ANYBODY' };
    for (const event of [anEvent('payin_1'), anEvent('payin_1'), unknown, unknown]) {
      await unitOfWork.run(({ receipts }) => receipts.firstReceipt(event));
    }
    expect(metrics.recorded.map(({ name, labels }) => [name, labels])).toEqual([
      ['webhooks_deduplicated_total', { event_type: 'PAYIN_NORMAL_SUCCEEDED' }],
      ['webhooks_deduplicated_total', { event_type: 'OTHER' }],
    ]);
  });
});

test.describe('WatchDashboard use case (unit)', () => {
  const figures: Figures = {
    payins: [],
    refunds: [],
    payinsWithoutResult: { count: 0, abandoned: 0 },
    refundsWithoutResult: { count: 0, abandoned: 0 },
    endedWithoutNotification: 3,
    settled: [{ currency: 'EUR', value: 2500, recent: { received: 0, given: 0 } }],
  };
  const watch = async (totals: (() => Promise<[]>) | undefined, read = () => Promise.resolve(figures)) => {
    const metrics = new RecordingMetrics();
    const clock = fixedClock(START.toISOString());
    const ledger = totals && { totals };
    const dashboard = new ReadDashboard({ figures: { read }, ledger, clock, onLedgerProblem: () => undefined });
    const { requestId } = context();
    const done = new WatchDashboard({ dashboard, metrics, clock, newRequestId: () => requestId }).execute();
    const failed = await done.then(
      () => false,
      () => true,
    );
    const valueOf = (name: string, labels: object) =>
      metrics.recorded.find(m => m.name === name && JSON.stringify(m.labels) === JSON.stringify(labels))?.value;
    return { failed, metrics, valueOf };
  };

  test('each alert at 1 or 0, the gap of each currency, and when they were read', async () => {
    const { valueOf } = await watch(() => Promise.resolve([]));
    expect(valueOf('dashboard_alerts', { alert: 'NOTIFICATIONS_MISSING' })).toBe(1);
    expect(valueOf('dashboard_alerts', { alert: 'LEDGER_GAP' })).toBe(1);
    expect(valueOf('dashboard_alerts', { alert: 'LEDGER_UNAVAILABLE' })).toBe(0);
    expect(valueOf('reconciliation_gap', { currency: 'EUR' })).toBe(2500);
    expect(valueOf('reconciliation_gap', { currency: 'USD' })).toBe(0);
    expect(valueOf('dashboard_read_timestamp_seconds', {})).toBe(START.getTime() / 1000);
  });

  test('no answer of the ledger: the gap is not said to be 0', async () => {
    const { metrics, valueOf } = await watch(() => Promise.reject(new Error('down')));
    expect(valueOf('dashboard_alerts', { alert: 'LEDGER_UNAVAILABLE' })).toBe(1);
    expect(metrics.recorded.filter(({ name }) => name === 'reconciliation_gap')).toEqual([]);
  });

  test('figures not read: nothing changes, not even the date', async () => {
    const { failed, metrics } = await watch(undefined, () => Promise.reject(new Error('database down')));
    expect(failed).toBe(true);
    expect(metrics.recorded).toEqual([]);
  });
});

test('an answer that repeats the first one is counted, by what it created (unit)', async () => {
  const metrics = new RecordingMetrics();
  const app = Fastify();
  registerRequestMetrics(app, metrics);
  const routes = ['/users', '/accounts', '/payins', '/admin/payins/:id/refunds'];
  for (const url of routes) {
    app.post<{ Querystring: { replayed: string } }>(url, async (req, reply) =>
      reply.code(201).header('Idempotent-Replayed', req.query.replayed).send({}),
    );
  }
  for (const url of routes) {
    for (const replayed of ['false', 'true']) await app.inject({ method: 'POST', url, query: { replayed } });
  }
  const operations = metrics.recorded.filter(({ name }) => name === 'idempotent_replays_total').map(m => m.labels);
  expect(operations).toEqual(
    ['create_payer', 'create_account', 'create_payin', 'create_refund'].map(operation => ({ operation })),
  );
  const durations = metrics.recorded.filter(({ name }) => name === 'http_request_duration_seconds');
  expect(durations).toHaveLength(8);
  expect(durations.at(-1)?.labels).toEqual({
    method: 'POST',
    route: '/admin/payins/{id}/refunds',
    status_class: '2xx',
  });
  await app.close();
});

test.describe('A caller that leaves before the answer (unit, real sockets)', () => {
  function signal<T>() {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>(done => (resolve = done));
    return { promise, resolve };
  }

  /** An API whose answer comes when the test says so; the caller opens its request, then cuts the connection. */
  async function cutRequest() {
    const metrics = new RecordingMetrics();
    const app = Fastify();
    registerRequestMetrics(app, metrics);
    const reached = signal<true>();
    const answer = signal<object>();
    const cut = signal<true>();
    app.get('/hooks/mangopay', (_req, reply) => {
      reply.raw.once('close', () => cut.resolve(true));
      reached.resolve(true);
      return answer.promise;
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const caller = connect(port, '127.0.0.1');
    caller.write('GET /hooks/mangopay?RessourceId=payin_m_1 HTTP/1.1\r\nHost: api\r\n\r\n');
    await reached.promise;
    caller.destroy();
    await cut.promise;
    return { app, metrics, answer };
  }
  const aborted = [
    {
      name: 'http_request_duration_seconds',
      value: expect.any(Number) as unknown,
      labels: { method: 'GET', route: '/hooks/mangopay', status_class: 'aborted' },
    },
  ];

  test('is measured when it leaves, even if nothing is ever answered', async () => {
    const { app, metrics, answer } = await cutRequest();
    expect(metrics.recorded).toEqual(aborted);
    answer.resolve({});
    await app.close();
  });

  test('is measured once, also when the answer is ready afterwards', async () => {
    const { app, metrics, answer } = await cutRequest();
    answer.resolve({ status: 'published' });
    await app.close(); // waits for the handler
    expect(metrics.recorded).toEqual(aborted);
  });

  test('an answer that was sent is measured once, when the connection closes too', async () => {
    const metrics = new RecordingMetrics();
    const app = Fastify();
    registerRequestMetrics(app, metrics);
    app.get('/health', () => Promise.resolve({}));
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    await (await fetch(`${url}/health`)).text();
    await app.close();
    expect(metrics.recorded.map(({ labels }) => labels)).toEqual([
      { method: 'GET', route: '/health', status_class: '2xx' },
    ]);
  });
});

test.describe('GET /metrics (unit, real app and real HTTP)', () => {
  /** A port that nobody uses now. */
  async function freePort(): Promise<number> {
    const server = createServer().listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise(resolve => server.close(resolve));
    return port;
  }
  const appOn = (port: number | undefined) =>
    buildApp(loadConfig({ LOG: 'off', TEST_HOOKS: '1', ...(port ? { METRICS_PORT: String(port) } : {}) }));

  test('on its own port only: routes as templates, no id, no address received; gone when the API stops', async () => {
    const port = await freePort();
    const app = appOn(port);
    await app.ready();
    const url = `http://127.0.0.1:${port}/metrics`;
    await app.inject({ url: '/health' });
    await app.inject({ url: '/users/usr_0123456789ab' });
    await app.inject({ url: '/somebody@example.com' });
    await app.inject({ method: 'PATCH', url: '/payins' });
    expect((await app.inject({ url: '/metrics' })).statusCode).toBe(404);
    const res = await fetch(url);
    const text = await res.text();
    expect(res.headers.get('content-type')).toContain('text/plain');
    const counted = (labels: string) => text.includes(`http_request_duration_seconds_count{${labels}}`);
    expect(counted('method="GET",route="/health",status_class="2xx"')).toBe(true);
    expect(counted('method="GET",route="/users/{id}",status_class="4xx"')).toBe(true);
    expect(counted('method="GET",route="unmatched",status_class="4xx"')).toBe(true);
    expect(counted('method="OTHER",route="unmatched",status_class="4xx"')).toBe(true);
    expect(text).toContain('payins_total{status="FAILED"} 0');
    expect(text).not.toMatch(/example\.com|usr_/);
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(404);
    expect((await fetch(url, { method: 'POST' })).status).toBe(404);
    await app.close();
    await expect(fetch(url)).rejects.toThrow();
  });

  test('a port already taken stops the start', async () => {
    const taken = createServer().listen(0, '127.0.0.1');
    await new Promise(resolve => taken.once('listening', resolve));
    const app = appOn((taken.address() as AddressInfo).port);
    await expect(app.ready()).rejects.toThrow('EADDRINUSE');
    await app.close();
    taken.close();
  });

  test('without METRICS_PORT: nothing, on the public port either', async () => {
    const app = appOn(undefined);
    expect((await app.inject({ url: '/metrics' })).statusCode).toBe(404);
    await app.close();
  });
});
