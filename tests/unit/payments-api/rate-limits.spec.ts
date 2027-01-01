import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import yaml from 'js-yaml';
import { expect, test } from '@playwright/test';
import { registerAccess } from '@payments-api/interface/http/access';
import { registerErrorPresenter } from '@payments-api/interface/http/presenters/error.presenter';
import { callerAddress, registerRateLimits } from '@payments-api/interface/http/rate-limits';
import { webhookRoutes } from '@payments-api/interface/http/routes/webhooks.routes';
import { validateAgainst } from '@support/contract';
import { appWithCapturedLogs } from './captured-logs';
import { RecordingMetrics } from './fakes';

const LOW = {
  RATE_LIMIT_CREATIONS_PER_MINUTE: '3',
  RATE_LIMIT_PASSWORDS_PER_MINUTE: '2',
  RATE_LIMIT_WEBHOOK_PER_MINUTE: '4',
};
const HOOK = '/hooks/mangopay?EventType=PAYIN_NORMAL_SUCCEEDED&RessourceId=payin_m_1&Date=1765980000';

interface Call {
  readonly method: 'GET' | 'POST' | 'PUT';
  readonly url: string;
  readonly from?: string;
  readonly headers?: Record<string, string>;
}
/** The real app in memory with low limits; `n` identical calls and their statuses. */
async function started(env: Record<string, string> = {}) {
  const { app, lines } = appWithCapturedLogs({ TEST_HOOKS: '1', TEST_SESSIONS: '1', ...LOW, ...env });
  const send = ({ method, url, from = '198.51.100.1', headers = {} }: Call) =>
    app.inject({ method, url, headers, remoteAddress: from, ...(method === 'GET' ? {} : { payload: {} }) });
  const statuses = async (n: number, call: Call) => {
    const all: number[] = [];
    for (let i = 0; i < n; i++) all.push((await send(call)).statusCode);
    return all;
  };
  const session = async (payload: object) => {
    const res = await app.inject({ method: 'POST', url: '/__test/sessions', payload });
    return { cookie: String(res.headers['set-cookie']).split(';')[0]! };
  };
  const user = async (id: string) => {
    const payload = { id, firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' };
    await app.inject({ method: 'POST', url: '/__test/users', payload });
    return session({ role: 'user', payerId: id });
  };
  return { app, lines, send, statuses, user, admin: () => session({ role: 'admin' }) };
}

test.describe('Limits of the routes (unit, real app in memory)', () => {
  test('one address creates too many payers: 429 with Retry-After and the error of the contract; another address goes on', async () => {
    const { app, send, statuses } = await started();
    const creation = { method: 'POST', url: '/users' } as const;
    expect(await statuses(4, creation)).toEqual([400, 400, 400, 429]);
    const refused = await send(creation);
    expect(refused.json()).toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
    expect(validateAgainst('Error', refused.json())).toEqual([]);
    expect(refused.headers['retry-after']).toBe('20');
    expect(refused.headers).toHaveProperty('x-request-id');
    expect(await statuses(1, { ...creation, from: '198.51.100.2' })).toEqual([400]);
    await app.close();
  });

  test('with a session, the person is counted and not the address: nobody pays for a colleague, nor escapes by moving', async () => {
    const { app, statuses, user } = await started();
    const [ada, grace] = [await user('usr_0123456789ab'), await user('usr_0123456789cd')];
    const pay = { method: 'POST', url: '/payins' } as const;
    expect(await statuses(3, { ...pay, headers: ada })).toEqual([400, 400, 400]);
    expect(await statuses(1, { ...pay, headers: ada, from: '198.51.100.2' })).toEqual([429]);
    expect(await statuses(1, { ...pay, headers: grace })).toEqual([400]);
    await app.close();
  });

  test('refunds are limited for each admin', async () => {
    const { app, statuses, admin } = await started();
    const refund = { method: 'POST', url: '/admin/payins/pay_0123456789ab/refunds', headers: await admin() } as const;
    expect(await statuses(4, refund)).toEqual([400, 400, 400, 429]);
    await app.close();
  });

  test('a refused session costs nothing to the person: 401 and 403 come before the limit', async () => {
    const { app, statuses, user } = await started();
    expect(await statuses(6, { method: 'POST', url: '/payins' })).toEqual(Array(6).fill(401));
    const headers = { ...(await user('usr_0123456789ab')), 'sec-fetch-site': 'cross-site' };
    expect(await statuses(6, { method: 'POST', url: '/payins', headers })).toEqual(Array(6).fill(403));
    await app.close();
  });

  test('sign-in and sign-up share one limit per address, whatever the e-mail', async () => {
    const { app, statuses } = await started();
    expect(await statuses(1, { method: 'POST', url: '/session' })).toEqual([400]);
    expect(await statuses(2, { method: 'POST', url: '/accounts' })).toEqual([400, 429]);
    expect(await statuses(1, { method: 'POST', url: '/session' })).toEqual([429]);
    expect(await statuses(1, { method: 'POST', url: '/users' })).toEqual([400]); // another limit
    await app.close();
  });

  test('the change of a password compares one too: limited for each person', async () => {
    const { app, statuses, user } = await started();
    const change = { method: 'PUT', url: '/account/password' } as const;
    expect(await statuses(3, { ...change, headers: await user('usr_0123456789ab') })).toEqual([400, 400, 429]);
    await app.close();
  });

  test('/health, /ready and the reads are never limited', async () => {
    const { app, statuses, user } = await started();
    for (const url of ['/health', '/ready'])
      expect(await statuses(20, { method: 'GET', url })).toEqual(Array(20).fill(200));
    const headers = await user('usr_0123456789ab');
    expect(await statuses(20, { method: 'GET', url: '/payins', headers })).toEqual(Array(20).fill(200));
    await app.close();
  });

  test('a refusal is in the logs with the name of its limit, never with the address', async () => {
    const { app, lines, statuses } = await started();
    await statuses(4, { method: 'POST', url: '/users', from: '198.51.100.77' });
    await app.close();
    const told = lines.filter(line => line['msg'] === 'too many requests, refused');
    expect(told).toEqual([expect.objectContaining({ limit: 'creations', requestId: expect.any(String) })]);
    expect(JSON.stringify(lines)).not.toContain('198.51.100');
  });
});

test.describe('Who calls (unit, real app in memory)', () => {
  const PROXY = '10.0.0.5';
  const creation = (from: string, forwarded: string): Call => ({
    ...{ method: 'POST', url: '/users', from },
    headers: { 'x-forwarded-for': forwarded },
  });

  test('no trusted proxy: X-Forwarded-For is ignored, inventing an address changes nothing', async () => {
    const { app, statuses } = await started();
    for (let i = 0; i < 3; i++) expect(await statuses(1, creation(PROXY, `203.0.113.${i}`))).toEqual([400]);
    expect(await statuses(1, creation(PROXY, '203.0.113.9'))).toEqual([429]);
    await app.close();
  });

  test('a trusted proxy: the address it saw is counted, whatever the caller had written before', async () => {
    const { app, statuses } = await started({ TRUSTED_PROXIES: '10.0.0.0/8' });
    for (let i = 0; i < 3; i++)
      expect(await statuses(1, creation(PROXY, `192.0.2.${i}, 203.0.113.1, 10.0.0.9`))).toEqual([400]);
    expect(await statuses(1, creation(PROXY, '192.0.2.50, 203.0.113.1, 10.0.0.9'))).toEqual([429]);
    expect(await statuses(1, creation(PROXY, '203.0.113.2'))).toEqual([400]);
    await app.close();
  });

  test('the same header sent by somebody else than the proxy is ignored', async () => {
    const { app, statuses } = await started({ TRUSTED_PROXIES: '10.0.0.0/8' });
    for (let i = 0; i < 3; i++) await statuses(1, creation('198.51.100.1', `203.0.113.${i}`));
    expect(await statuses(1, creation('198.51.100.1', '203.0.113.9'))).toEqual([429]);
    await app.close();
  });

  for (const [address, counted] of [
    ['198.51.100.1', '198.51.100.1'],
    ['::ffff:198.51.100.1', '198.51.100.1'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
    ['2001:DB8:0001:0002::9', '2001:db8:1:2'],
    ['2001:db8::9', '2001:db8:0:0'],
    ['2001::3:4:5:6:7', '2001:0:0:3'],
    ['::1', '0:0:0:0'],
    ['fe80::1%eth0', 'fe80:0:0:0'],
    ['not an address', 'unknown'],
    ['', 'unknown'],
  ] as const) {
    test(`address "${address}" is counted as "${counted}"`, () => expect(callerAddress(address)).toBe(counted));
  }
});

test.describe('The limit of the webhook (unit)', () => {
  /** Only the webhook, on a clock that moves when told. `asked` = what reaches the use case, so Mangopay. */
  async function aWebhook(webhook: number) {
    let now = Date.parse('2027-01-01T12:00:00.000Z');
    const asked: string[] = [];
    const app = Fastify();
    registerErrorPresenter(app);
    registerAccess(app, { execute: () => Promise.reject(new Error('the webhook ignores sessions')) });
    const metrics = new RecordingMetrics();
    registerRateLimits(app, {
      metrics,
      perMinute: { creations: 1, passwords: 1, webhook },
      clock: { now: () => new Date(now) },
    });
    const receive = {
      execute: ({ resourceId }: { resourceId: string }) => {
        asked.push(resourceId);
        return Promise.resolve('published');
      },
    };
    webhookRoutes(app, { receive: receive as unknown as Parameters<typeof webhookRoutes>[1]['receive'] });
    const notify = (remoteAddress: string) => app.inject({ url: HOOK, remoteAddress });
    return { app, metrics, asked, notify, pass: (ms: number) => void (now += ms) };
  }

  test('refused, a notification is not accepted: 429, Mangopay not asked; sent again 10 minutes later, it is published', async () => {
    const { app, metrics, asked, notify, pass } = await aWebhook(2);
    const mangopay = '203.0.113.1';
    for (let i = 0; i < 2; i++) await notify(mangopay);
    expect(metrics.recorded).toEqual([]);
    const refused = await notify(mangopay);
    expect([refused.statusCode, refused.headers['retry-after']]).toEqual([429, '30']);
    expect(metrics.recorded).toEqual([{ name: 'rate_limited_total', value: 1, labels: { limit: 'webhook' } }]);
    expect(asked).toHaveLength(2);
    pass(600_000);
    const again = await notify(mangopay);
    expect([again.statusCode, again.json()]).toEqual([200, { status: 'published' }]);
    expect(asked).toHaveLength(3);
    await app.close();
  });

  test('a flood from another address takes nothing from Mangopay', async () => {
    const { app, notify } = await aWebhook(2);
    for (let i = 0; i < 50; i++) await notify('198.51.100.66');
    expect((await notify('198.51.100.66')).statusCode).toBe(429);
    expect((await notify('203.0.113.1')).statusCode).toBe(200);
    await app.close();
  });
});

test.describe('Limits and contract', () => {
  interface Operation {
    readonly responses: Readonly<Record<string, object>>;
  }
  const { paths } = yaml.load(readFileSync('contracts/payments-api.yaml', 'utf8')) as {
    paths: Record<string, Record<string, Operation>>;
  };
  const operations = Object.entries(paths).flatMap(([path, item]) =>
    Object.entries(item).map(([method, { responses }]) => ({ method, path, limited: '429' in responses })),
  );

  test('each operation that creates something declares its 429', () => {
    const creations = operations.filter(({ method }) => method === 'post');
    expect(creations.length).toBeGreaterThanOrEqual(5);
    expect(creations.filter(({ limited }) => !limited)).toEqual([]);
  });

  test('the operations that refuse a second call, with limits of one, are exactly those that declare a 429', async () => {
    const one = Object.fromEntries(Object.keys(LOW).map(name => [name, '1']));
    const { app, send, admin } = await started(one);
    for (const [i, { method, path, limited }] of operations.entries()) {
      const call = {
        method: method.toUpperCase() as Call['method'],
        url: path.replace('{id}', 'pay_0123456789ab'),
        ...{ from: `198.51.100.${i}`, headers: await admin() }, // nothing shared between two operations
      };
      expect((await send(call)).statusCode, `${method} ${path}`).not.toBe(429);
      expect.soft((await send(call)).statusCode === 429, `${method} ${path}`).toBe(limited);
    }
    await app.close();
  });
});
