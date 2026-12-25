import { test, expect } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { aPayment, pay } from '@support/payins';
import { asNewUser } from '@support/sessions';
import { payinCalls, resetWireMock, userCalls } from '@support/wiremock';

const body = { firstName: 'Wassim', lastName: 'Askri', email: 'wassim@example.com' };

test.describe('Idempotency — a payer is never created twice', () => {
  test.beforeEach(resetWireMock);

  test('missing Idempotency-Key is refused before calling Mangopay', async ({ request }) => {
    const res = await request.post('/users', { data: body });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(await userCalls()).toHaveLength(0);
  });

  test('a too-short key is refused', async ({ request }) => {
    const res = await request.post('/users', { headers: { 'Idempotency-Key': 'abc' }, data: body });
    expect(res.status()).toBe(400);
  });

  test('same key + same body replays the first result and calls Mangopay once', async ({ request }) => {
    const key = newKey();
    const first = await request.post('/users', { headers: { 'Idempotency-Key': key }, data: body });
    const second = await request.post('/users', { headers: { 'Idempotency-Key': key }, data: body });

    expect(first.status(), await first.text()).toBe(201);
    expect(second.status()).toBe(201);
    expect(first.headers()['idempotent-replayed']).toBe('false');
    expect(second.headers()['idempotent-replayed']).toBe('true');
    expect(await second.json()).toEqual(await first.json());
    expect(await userCalls()).toHaveLength(1);
  });

  test('same key + different body is refused with 422 and nothing is created', async ({ request }) => {
    const key = newKey();
    await request.post('/users', { headers: { 'Idempotency-Key': key }, data: body });
    const res = await request.post('/users', {
      headers: { 'Idempotency-Key': key },
      data: { ...body, email: 'other@example.com' },
    });
    expect(res.status()).toBe(422);
    const err = await res.json();
    expect(err.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(validateAgainst('Error', err)).toEqual([]);
    expect(await userCalls()).toHaveLength(1);
  });

  test('5 concurrent calls with the same key create one user (double-click on "Pay")', async ({ request }) => {
    const key = newKey();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => request.post('/users', { headers: { 'Idempotency-Key': key }, data: body })),
    );
    const ids = new Set(await Promise.all(responses.map(async r => (await r.json()).id)));
    expect(responses.map(r => r.status())).toEqual([201, 201, 201, 201, 201]);
    expect(ids.size).toBe(1);
    expect(await userCalls()).toHaveLength(1);
  });

  test('one key used at the same time for a payer and for two payments: one is done, the others are refused', async ({
    request,
  }) => {
    const owner = await asNewUser(request);
    const payment = aPayment(owner.payerId);
    await resetWireMock(); // forgets the call of that payer
    const headers = { ...owner.headers, 'Idempotency-Key': newKey() };
    const responses = await Promise.all([
      request.post('/users', { headers, data: body }),
      pay(request, payment, headers),
      pay(request, { ...payment, amount: { value: 2600, currency: 'EUR' } }, headers),
    ]);
    expect(responses.map(r => r.status()).sort()).toEqual([201, 422, 422]);
    expect([...(await userCalls()), ...(await payinCalls())]).toHaveLength(1);
  });

  test('two clients never share a key at Mangopay, even with the same body', async ({ request }) => {
    for (const key of [newKey(), newKey()]) {
      await request.post('/users', { headers: { 'Idempotency-Key': key }, data: body });
    }
    const calls = await userCalls();
    expect(calls).toHaveLength(2);
    expect(calls[0]?.headers['Idempotency-Key']).not.toBe(calls[1]?.headers['Idempotency-Key']);
  });
});
