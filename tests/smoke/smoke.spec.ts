import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

// Smoke suite: the few checks that prove an environment is alive and usable.
// Runs against ANY deployed environment (test, preprod, prod) through TARGET_URL:
// no test hooks, no WireMock, no data seeding - only the public API.
test.describe('smoke', () => {
  test('health: up, and reports which provider and event bus it uses', async ({ request }) => {
    const res = await request.get('/health');
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('ok');
    expect(['mock', 'sandbox']).toContain(body.providerMode);
    expect(['kafka', 'memory']).toContain(body.eventBus);
  });

  test('ready: the event bus is reachable, and the X-Request-Id sent comes back', async ({ request }) => {
    const requestId = randomUUID();
    const res = await request.get('/ready', { headers: { 'X-Request-Id': requestId } });
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('ready');
    expect(res.headers()['x-request-id']).toBe(requestId);
  });

  test('payer: create, replay with the same key, read back', async ({ request }) => {
    const key = randomUUID();
    const data = { firstName: 'Smoke', lastName: 'Test', email: `smoke+${Date.now()}@example.com` };
    const created = await request.post('/users', { headers: { 'Idempotency-Key': key }, data });
    expect(created.status()).toBe(201);
    const payer = await created.json();

    const replay = await request.post('/users', { headers: { 'Idempotency-Key': key }, data });
    expect(replay.headers()['idempotent-replayed']).toBe('true');
    expect((await replay.json()).id).toBe(payer.id);

    const read = await request.get(`/users/${payer.id}`);
    expect(read.status()).toBe(200);
  });

  test('webhook: a notification is accepted once, the retry is a duplicate', async ({ request }) => {
    const url = `/hooks/mangopay?EventType=PAYIN_NORMAL_SUCCEEDED&RessourceId=smoke_${Date.now()}&Date=1765980000`;
    expect((await (await request.get(url)).json()).status).toBe('published');
    expect((await (await request.get(url)).json()).status).toBe('duplicate');
  });

  test('errors keep the contract shape: unknown payer is 404 { code, message }', async ({ request }) => {
    const res = await request.get('/users/usr_000000000000');
    expect(res.status()).toBe(404);
    expect(await res.json()).toEqual({ code: 'NOT_FOUND', message: expect.any(String) });
  });
});
