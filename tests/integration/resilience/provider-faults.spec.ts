import { test, expect, type APIRequestContext } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { faults, resetWireMock, tokenCalls, userCalls, USERS_PATH } from '@support/wiremock';

// The API under test runs with PROVIDER_MAX_ATTEMPTS=3 and PROVIDER_TIMEOUT_MS=800 (see playwright.config.ts).
const body = { firstName: 'Wassim', lastName: 'Askri', email: 'wassim@example.com' };
const create = (request: APIRequestContext, key = newKey()) =>
  request.post('/users', { headers: { 'Idempotency-Key': key }, data: body });

test.describe('Provider faults — Mangopay down, slow or refusing', () => {
  test.beforeEach(resetWireMock);

  test('2 x 503 then OK: the API retries and the client sees a normal 201', async ({ request }) => {
    await faults.failThenRecover(2, 503);
    const res = await create(request);
    expect(res.status()).toBe(201);
    expect(validateAgainst('User', await res.json())).toEqual([]);

    const calls = await userCalls();
    expect(calls).toHaveLength(3);
    // every retry carries the same key: Mangopay can deduplicate
    expect(new Set(calls.map(c => c.headers['Idempotency-Key'])).size).toBe(1);
  });

  test('Mangopay always 503: 3 attempts then a clean 502 PROVIDER_UNAVAILABLE', async ({ request }) => {
    await faults.always(503);
    const res = await create(request);
    expect(res.status()).toBe(502);
    const err = await res.json();
    expect(err.code).toBe('PROVIDER_UNAVAILABLE');
    expect(validateAgainst('Error', err)).toEqual([]);
    expect(res.headers()['provider-attempts']).toBe('3');
    expect(await userCalls()).toHaveLength(3);
  });

  test('Mangopay 400: no retry (the request is wrong), 502 PROVIDER_REJECTED', async ({ request }) => {
    await faults.always(400);
    const res = await create(request);
    expect(res.status()).toBe(502);
    expect((await res.json()).code).toBe('PROVIDER_REJECTED');
    expect(await userCalls()).toHaveLength(1);
  });

  test('Mangopay 401 (token revoked): one new token, the call is replayed with the same key, 201', async ({
    request,
  }) => {
    await faults.tokenRevoked(newKey());
    const res = await create(request);
    expect(res.status(), await res.text()).toBe(201);
    expect(await tokenCalls()).toHaveLength(1);
    const calls = await userCalls();
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map(c => c.headers['Idempotency-Key'])).size).toBe(1);

    // the new token is kept for the next requests
    expect((await create(request)).status()).toBe(201);
    expect(await tokenCalls()).toHaveLength(1);
  });

  test('Mangopay 401 again with the new token: 502 PROVIDER_REJECTED after 2 calls', async ({ request }) => {
    await faults.always(401);
    const res = await create(request);
    expect(res.status()).toBe(502);
    const err = await res.json();
    expect(err.code).toBe('PROVIDER_REJECTED');
    expect(validateAgainst('Error', err)).toEqual([]);
    expect(res.headers()['provider-attempts']).toBe('2');
    expect(await userCalls()).toHaveLength(2);
    expect(await tokenCalls()).toHaveLength(1);
  });

  test('Mangopay 429 (rate limit) is retried like a 5xx', async ({ request }) => {
    await faults.failThenRecover(1, 429);
    const res = await create(request);
    expect(res.status()).toBe(201);
    expect(await userCalls()).toHaveLength(2);
  });

  for (const [label, retryAfter, waitMs] of [
    ['Retry-After: 1 is waited', '1', 1000],
    ['Retry-After: 60 is cut to 2 s, the client does not wait a minute', '60', 2000],
    ['an unreadable Retry-After changes nothing', 'later', 50],
  ] as const) {
    test(`Mangopay 429, ${label}`, async ({ request }) => {
      await faults.failThenRecover(1, 429, { 'Retry-After': retryAfter });
      const started = Date.now();
      const res = await create(request);
      const elapsed = Date.now() - started;
      expect(res.status()).toBe(201);
      expect(await userCalls()).toHaveLength(2);
      expect(elapsed).toBeGreaterThanOrEqual(waitMs - 5); // a timer can fire a little early
      expect(elapsed).toBeLessThan(waitMs + 900); // under the next value of the table
    });
  }

  test('Mangopay slower than the timeout: 504 PROVIDER_TIMEOUT after 3 attempts', async ({ request }) => {
    await faults.slow(1500);
    const started = Date.now();
    const res = await create(request);
    expect(res.status()).toBe(504);
    expect((await res.json()).code).toBe('PROVIDER_TIMEOUT');
    expect(res.headers()['provider-attempts']).toBe('3');
    // 3 x 800 ms timeout + backoff, far from hanging forever
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('Mangopay 200 whose body never ends: 504 PROVIDER_TIMEOUT after 3 attempts, never 500', async ({ request }) => {
    await faults.stalledBody(4000, 'POST', USERS_PATH);
    const res = await create(request);
    expect([res.status(), (await res.json()).code]).toEqual([504, 'PROVIDER_TIMEOUT']);
    expect(res.headers()['provider-attempts']).toBe('3');
  });

  test('connection reset: retried, then 502 PROVIDER_UNAVAILABLE', async ({ request }) => {
    await faults.connectionReset();
    const res = await create(request);
    expect(res.status()).toBe(502);
    expect((await res.json()).code).toBe('PROVIDER_UNAVAILABLE');
    expect(await userCalls()).toHaveLength(3);
  });

  for (const [label, body, attempts] of [
    ['invalid JSON', '{"Id":"user_m_', '3'],
    ['an empty body', '', '3'],
    ['no Id', '{"Email":"wassim@example.com"}', '1'],
  ] as const) {
    test(`Mangopay 200 with ${label}: 502 PROVIDER_UNAVAILABLE, never 500, and nothing kept`, async ({ request }) => {
      const key = newKey();
      await faults.alwaysAnswers(body);
      const res = await create(request, key);
      expect(res.status()).toBe(502);
      const err = await res.json();
      expect(err.code).toBe('PROVIDER_UNAVAILABLE');
      expect(validateAgainst('Error', err)).toEqual([]);
      expect(res.headers()['provider-attempts']).toBe(attempts);
      expect(await userCalls()).toHaveLength(Number(attempts));

      await resetWireMock(); // no half-created payer behind the key: the same request starts again
      const retry = await create(request, key);
      expect(retry.status()).toBe(201);
      expect(retry.headers()['idempotent-replayed']).toBe('false');
    });
  }

  test('a failed call is not cached: the client can retry with the same key once Mangopay is back', async ({
    request,
  }) => {
    const key = newKey();
    await faults.always(503);
    expect((await create(request, key)).status()).toBe(502);

    await resetWireMock(); // Mangopay is back
    const retry = await create(request, key);
    expect(retry.status()).toBe(201);
    expect(retry.headers()['idempotent-replayed']).toBe('false');
  });
});
