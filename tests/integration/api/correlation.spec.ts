import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';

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

  test('returns the id on a 404 for an unknown payer', async ({ request }) => {
    const id = randomUUID();
    const res = await request.get('/users/usr_000000000000', { headers: { 'X-Request-Id': id } });
    expect(res.status()).toBe(404);
    expect(res.headers()['x-request-id']).toBe(id);
  });

  test('returns the id on a route that does not exist', async ({ request }) => {
    const res = await request.get('/no-such-route');
    expect(res.status()).toBe(404);
    expect(res.headers()['x-request-id']).toMatch(UUID);
  });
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
