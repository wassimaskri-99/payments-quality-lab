import { test, expect } from '@playwright/test';
import { Writable } from 'node:stream';
import { loggableId } from '@payments-api/infrastructure/logging/request-line';
import { maskEmail } from '@payments-api/infrastructure/logging/redaction';
import { requestIdFrom } from '@payments-api/interface/http/correlation';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';

const CLIENT_ID = '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f';
const GENERATED = '11111111-2222-4333-8444-555555555555';
const generate = () => GENERATED;

test.describe('requestIdFrom (unit)', () => {
  test('keeps a UUID sent by the client', () => {
    expect(requestIdFrom(CLIENT_ID, generate)).toBe(CLIENT_ID);
  });

  test('keeps an upper-case UUID as sent', () => {
    expect(requestIdFrom(CLIENT_ID.toUpperCase(), generate)).toBe(CLIENT_ID.toUpperCase());
  });

  for (const [label, header] of [
    ['no header', undefined],
    ['an empty header', ''],
    ['a value that is not a UUID', 'not-a-uuid'],
    ['a UUID followed by a new line (log injection)', `${CLIENT_ID}\nfake log line`],
    ['a UUID with extra characters', `${CLIENT_ID}0`],
    ['the header sent twice', [CLIENT_ID, CLIENT_ID]],
  ] as const) {
    test(`generates a new id for ${label}`, () => {
      expect(requestIdFrom(header, generate)).toBe(GENERATED);
    });
  }
});

test.describe('maskEmail (unit)', () => {
  for (const [email, masked] of [
    ['wassim@example.com', 'w***@example.com'],
    ['a@b.co', 'a***@b.co'],
    ['@example.com', '***@example.com'],
    ['no-at-sign', '***'],
    ['', '***'],
  ] as const) {
    test(`masks ${JSON.stringify(email)} as ${masked}`, () => {
      expect(maskEmail(email)).toBe(masked);
    });
  }

  test('masks a value that is not a string', () => {
    expect(maskEmail(42)).toBe('***');
  });
});

/** Builds the real app with JSON logs written into `lines`. */
function appWithCapturedLogs() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      done();
    },
  });
  const app = buildApp(loadConfig({ LOG: 'on' }), stream);
  return { app, lines };
}

test.describe('API logs (unit, real app, captured logs)', () => {
  test('every log line of a request carries its X-Request-Id', async () => {
    const { app, lines } = appWithCapturedLogs();
    const res = await app.inject({ method: 'GET', url: '/health', headers: { 'x-request-id': CLIENT_ID } });
    await app.close();
    const requestLines = lines.filter(l => l['req'] !== undefined || l['res'] !== undefined);
    expect(res.headers['x-request-id']).toBe(CLIENT_ID);
    expect(requestLines.length).toBeGreaterThan(0);
    expect(requestLines.every(l => l['requestId'] === CLIENT_ID)).toBe(true);
  });

  test('an email written in a log line is masked, at any depth', async () => {
    const { app, lines } = appWithCapturedLogs();
    app.log.info({ email: 'wassim@example.com', payer: { email: 'ada@example.com' } }, 'payer seen');
    await app.close();
    const line = lines.find(l => l['msg'] === 'payer seen');
    expect(line).toMatchObject({ email: 'w***@example.com', payer: { email: 'a***@example.com' } });
    expect(JSON.stringify(lines)).not.toContain('wassim@example.com');
    expect(JSON.stringify(lines)).not.toContain('ada@example.com');
  });

  test('a request body is never logged', async () => {
    const { app, lines } = appWithCapturedLogs();
    await app.inject({
      method: 'POST',
      url: '/users',
      headers: { 'content-type': 'application/json' },
      payload: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' },
    });
    await app.close();
    expect(JSON.stringify(lines)).not.toContain('Lovelace');
    expect(JSON.stringify(lines)).not.toContain('ada@example.com');
  });
});

test.describe('What a request leaves in the logs (unit, real app, captured logs)', () => {
  const HOOK = '/hooks/mangopay?EventType=PAYIN_NORMAL_SUCCEEDED&Date=1765980000&RessourceId=';
  const PAYIN = 'payin_m_01JMOCK0000000000000000001';
  const logsOf = async (url: string) => {
    const { app, lines } = appWithCapturedLogs();
    const res = await app.inject({ method: 'GET', url, remoteAddress: '203.0.113.7' });
    await app.close();
    return { status: res.statusCode, body: res.body, lines, request: lines.find(l => l['req'] !== undefined)?.['req'] };
  };

  for (const [what, url, status, route] of [
    ['a query string, 200', '/health?email=ada@example.com', 200, '/health'],
    ['a query string, 404', '/users/usr_000000000000?email=ada@example.com', 404, '/users/:id'],
    ['an id, 404', '/payins/ada@example.com', 404, '/payins/:id'],
    ['an id with its @ encoded, 404', '/users/ada%40example.com', 404, '/users/:id'],
    ['an unknown path, 404', '/nope/ada@example.com', 404, 'unmatched'],
    ['an id that is too long, 404', `/users/${'a'.repeat(100)}ada@example.com`, 404, 'unmatched'],
    ['an address that cannot be decoded, 400', '/users/%zz?email=ada@example.com', 400, 'unmatched'],
    ['the RessourceId of a webhook, 200', `${HOOK}ada@example.com`, 200, '/hooks/mangopay'],
    [
      'the RessourceId of a refused webhook, 400',
      '/hooks/mangopay?RessourceId=ada@example.com',
      400,
      '/hooks/mangopay',
    ],
  ] as const) {
    test(`an email in ${what}: in no line, in no answer; neither is the IP address`, async () => {
      const seen = await logsOf(url);
      expect(seen.status).toBe(status);
      expect(JSON.stringify(seen.lines)).not.toMatch(/ada(@|%40)example|203\.0\.113\.7|remotePort/);
      expect(seen.body).not.toMatch(/ada(@|%40)example/);
      if (!url.includes('usr_')) expect(seen.request).toEqual({ method: 'GET', route });
    });
  }

  for (const [url, route, resource] of [
    [`${HOOK}${PAYIN}`, '/hooks/mangopay', PAYIN],
    [`/hooks/mangopay?RessourceId=${PAYIN}`, '/hooks/mangopay', PAYIN], // refused: this is how it is found
    ['/payins/pay_000000000000', '/payins/:id', 'pay_000000000000'],
  ] as const) {
    test(`${url}: the request line keeps the route and the resource`, async () => {
      expect((await logsOf(url)).request).toEqual({ method: 'GET', route, resource });
    });
  }

  test('a success of a pay-in we do not know: the warning names it only when it looks like an id', async () => {
    const warningOf = async (id: string) =>
      (await logsOf(`${HOOK}${id}`)).lines.find(l => String(l['msg']).startsWith('success notified'));
    expect(await warningOf(PAYIN)).toMatchObject({ resourceId: PAYIN });
    const warning = await warningOf('ada@example.com');
    expect(warning).toBeDefined();
    expect(warning).not.toHaveProperty('resourceId');
  });
});

test.describe('loggableId (unit)', () => {
  for (const id of ['a', 'pay_0-Z', 'x'.repeat(64)]) {
    test(`keeps "${id}"`, () => expect(loggableId(id)).toBe(id));
  }
  for (const other of ['', 'x'.repeat(65), 'a@b.co', 'a b', 'a.b', 'a\n', 'é', 42, undefined, ['a']]) {
    test(`drops ${JSON.stringify(other)}`, () => expect(loggableId(other)).toBeUndefined());
  }
});
