import { test, expect, type APIRequestContext } from '@playwright/test';
import { newKey } from '@support/keys';
import { faults, lookupCalls, resetWireMock, userCalls } from '@support/wiremock';

// Mangopay does not replay an answer: a key seen in the last 24 hours gets 409, whatever the first answer was, and the
// original answer is read at GET /responses/{key} (docs/adr/0012-mangopay-idempotency.md).
const payer = { firstName: 'Alex', lastName: 'Smith', email: 'alex.smith@example.com' };
const create = (request: APIRequestContext, key: string = newKey(), data: object = payer) =>
  request.post('/users', { headers: { 'Idempotency-Key': key }, data });
const keysSent = async () => (await userCalls()).map(call => call.headers['Idempotency-Key'] ?? '');

test.describe('Idempotency as Mangopay does it', () => {
  test.beforeEach(resetWireMock);

  test('created at Mangopay but answered too late: the retry gets 409 and finds the user already created', async ({
    request,
  }) => {
    await faults.processedOnce(1500, { StatusCode: '200', Resource: { Id: 'user_m_01JALREADYCREATED000000000' } });
    const res = await create(request);
    expect(res.status(), await res.text()).toBe(201);
    expect((await res.json()).providerUserId).toBe('user_m_01JALREADYCREATED000000000');
    const [first, second] = await keysSent();
    expect(second).toBe(first);
    const lookups = await lookupCalls();
    expect(lookups).toHaveLength(1);
    expect(lookups[0]!.url).toContain(`/responses/${first}`);
  });

  test('created at Mangopay but its 200 is not valid JSON: the retry finds the user, none is created twice', async ({
    request,
  }) => {
    await faults.processedUnreadable({ StatusCode: '200', Resource: { Id: 'user_m_01JUNREADABLE00000000000' } });
    const res = await create(request);
    expect(res.status(), await res.text()).toBe(201);
    expect((await res.json()).providerUserId).toBe('user_m_01JUNREADABLE00000000000');
    expect(new Set(await keysSent()).size).toBe(1);
  });

  test('created at Mangopay but answered without Id: the same request again finds the user', async ({ request }) => {
    const key = newKey();
    await faults.alwaysAnswers('{}');
    expect((await create(request, key)).status()).toBe(502);
    const [first] = await keysSent();
    await resetWireMock();
    await faults.always(409);
    await faults.keyAlreadyUsedBy({ StatusCode: '200', Resource: { Id: 'user_m_01JWITHOUTID0000000000000' } });
    const retry = await create(request, key);
    expect(retry.status(), await retry.text()).toBe(201);
    expect((await retry.json()).providerUserId).toBe('user_m_01JWITHOUTID0000000000000');
    expect(await keysSent()).toEqual([first]);
  });

  for (const [StatusCode, code] of [
    ['400', 'PROVIDER_REJECTED'],
    ['429', 'PROVIDER_UNAVAILABLE'],
    ['500', 'PROVIDER_UNAVAILABLE'],
  ] as const) {
    test(`409, and the original answer was ${StatusCode}: 502 ${code}, no new user is asked`, async ({ request }) => {
      await faults.always(409);
      await faults.keyAlreadyUsedBy({ StatusCode, Resource: { Message: 'original error' } });
      const res = await create(request);
      expect(res.status()).toBe(502);
      expect((await res.json()).code).toBe(code);
      expect(await userCalls()).toHaveLength(1);
    });
  }

  test('409 but Mangopay does not know the key yet: 502 PROVIDER_UNAVAILABLE, the client can try again', async ({
    request,
  }) => {
    await faults.always(409);
    await faults.lookupUnknown();
    const res = await create(request);
    expect(res.status()).toBe(502);
    expect((await res.json()).code).toBe('PROVIDER_UNAVAILABLE');
  });

  test('a key valid here but not at Mangopay (64 characters, underscores) still creates the payer', async ({
    request,
  }) => {
    const res = await create(request, `client_key_${newKey()}`.padEnd(64, '_'));
    expect(res.status(), await res.text()).toBe(201);
    expect((await keysSent())[0]).toMatch(/^[A-Za-z0-9-]{16,36}$/);
  });

  test('a corrected form with the same key, after a refusal, is a new request for Mangopay', async ({ request }) => {
    const key = newKey();
    await faults.always(400);
    expect((await create(request, key)).status()).toBe(502);
    const [refused] = await keysSent();
    await resetWireMock();
    expect((await create(request, key, { ...payer, lastName: 'Smyth' })).status()).toBe(201);
    expect((await keysSent())[0]).not.toBe(refused);
  });
});
