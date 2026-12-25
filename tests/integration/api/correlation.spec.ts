import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { asAdmin, asNobody } from '@support/sessions';

// X-Request-Id (docs/adr/0007-correlation-id.md): one id per request, reused from the client when it is a UUID,
// returned on every response (errors included). Mangopay: resilience/provider-correlation.spec.ts; events: webhook.spec.ts.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test.describe('X-Request-Id correlation', () => {
  test('reuses the X-Request-Id sent by the client when it is a UUID', async ({ request }) => {
    const id = randomUUID();
    const res = await request.get('/health', { headers: { 'X-Request-Id': id } });
    expect(res.headers()['x-request-id']).toBe(id);
  });

  test('generates a UUID when the client sends none', async ({ request }) => {
    const res = await request.get('/health');
    expect(res.headers()['x-request-id']).toMatch(UUID);
  });

  test('replaces a malformed X-Request-Id instead of trusting it', async ({ request }) => {
    // (a new line cannot even be sent by an HTTP client; that case is covered by the requestIdFrom unit test)
    const res = await request.get('/health', { headers: { 'X-Request-Id': 'not-a-uuid; drop table payers' } });
    expect(res.status()).toBe(200);
    expect(res.headers()['x-request-id']).toMatch(UUID);
  });

  test('gives two requests without an id two different ids', async ({ request }) => {
    const first = (await request.get('/health')).headers()['x-request-id'];
    const second = (await request.get('/health')).headers()['x-request-id'];
    expect(first).not.toBe(second);
  });

  test('returns the id on a 400 validation error', async ({ request }) => {
    const id = randomUUID();
    const res = await request.post('/users', {
      headers: { 'Idempotency-Key': newKey(), 'X-Request-Id': id },
      data: { firstName: 'A', lastName: 'B' },
    });
    expect(res.status()).toBe(400);
    expect(res.headers()['x-request-id']).toBe(id);
  });

  test('returns the id on a 404 for an unknown payer', { tag: '@test-session' }, async ({ request }) => {
    const id = randomUUID();
    const { headers } = await asAdmin(request);
    const res = await request.get('/users/usr_000000000000', { headers: { ...headers, 'X-Request-Id': id } });
    expect(res.status()).toBe(404);
    expect(res.headers()['x-request-id']).toBe(id);
  });

  test('returns the id on a 401 without a session', async ({ playwright, baseURL }) => {
    const nobody = await asNobody(playwright, baseURL);
    const id = randomUUID();
    const res = await nobody.get('/users/usr_000000000000', { headers: { 'X-Request-Id': id } });
    expect([res.status(), res.headers()['x-request-id']]).toEqual([401, id]);
    await nobody.dispose();
  });

  test('returns the id on a route that does not exist', async ({ request }) => {
    const res = await request.get('/no-such-route');
    expect(res.status()).toBe(404);
    expect(res.headers()['x-request-id']).toMatch(UUID);
  });
});

test.describe('An address or a method the API does not serve', () => {
  for (const [what, method, path, status, code] of [
    ['an unknown route', 'GET', '/no-such-route?email=jean@example.com', 404, 'NOT_FOUND'],
    ['a method that is not served', 'DELETE', '/payins?email=jean@example.com', 404, 'NOT_FOUND'],
    ['an address that cannot be decoded', 'GET', '/users/%zz?jean@example.com', 400, 'VALIDATION_ERROR'],
    ['an id of 101 characters', 'GET', `/payins/${'a'.repeat(86)}jean@example.com`, 404, 'NOT_FOUND'],
  ] as const) {
    test(`${what}: ${status}, { code, message } like every error, an X-Request-Id, no copy of the address`, async ({
      request,
    }) => {
      const res = await request.fetch(path, { method });
      const body = await res.json();
      expect.soft([res.status(), body.code]).toEqual([status, code]);
      expect.soft(validateAgainst('Error', body)).toEqual([]);
      expect.soft(res.headers()['x-request-id']).toMatch(UUID);
      expect.soft(JSON.stringify(body)).not.toContain('jean@example.com');
    });
  }
});

test.describe('A request that is not HTTP', () => {
  /** What the API answers to these bytes: HTTP clients refuse to send them. */
  const answerTo = (bytes: string, baseURL: string) =>
    new Promise<string>((resolve, reject) => {
      const { hostname, port } = new URL(baseURL);
      const socket = connect(Number(port), hostname, () => socket.write(bytes));
      let answer = '';
      socket.on('data', chunk => (answer += chunk.toString()));
      socket.on('close', () => resolve(answer));
      socket.on('error', reject);
    });

  for (const [what, bytes, status] of [
    ['garbage', 'jean@example.com\r\n\r\n', 400],
    ['an address longer than the server reads', `GET /jean@example.com${'a'.repeat(20_000)} HTTP/1.1\r\n\r\n`, 431],
  ] as const) {
    test(`${what}: ${status}, { code, message } and an X-Request-Id`, async ({ baseURL }) => {
      const answer = await answerTo(bytes, baseURL!);
      const [head, body] = answer.split('\r\n\r\n');
      expect(head).toMatch(new RegExp(`^HTTP/1.1 ${status} `));
      expect(/^X-Request-Id: (.*)$/m.exec(head!)?.[1]).toMatch(UUID);
      expect(validateAgainst('Error', JSON.parse(body!))).toEqual([]);
      expect(answer).not.toContain('jean');
    });
  }
});

test.describe('GET /ready', () => {
  test.afterEach(async ({ request }) => {
    await request.put('/__test/event-bus', { data: { down: false } });
  });

  test('answers 200 with the Ready schema when everything is reachable', async ({ request }) => {
    const res = await request.get('/ready');
    expect(res.status()).toBe(200);
    expect(validateAgainst('Ready', await res.json())).toEqual([]);
  });

  const durable = process.env.PERSISTENCE === 'postgres'; // then the outbox keeps the events
  test(`event bus down: ${durable ? '200, the outbox keeps the events' : '503 NOT_READY'}`, async ({ request }) => {
    await request.put('/__test/event-bus', { data: { down: true } });
    const res = await request.get('/ready');
    const body = await res.json();
    expect(res.status()).toBe(durable ? 200 : 503);
    expect(validateAgainst(durable ? 'Ready' : 'Error', body)).toEqual([]);
    expect(body).toMatchObject(durable ? { status: 'ready' } : { code: 'NOT_READY' });
  });
});
