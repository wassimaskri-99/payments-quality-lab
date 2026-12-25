import { expect, test } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { aPayment, pay } from '@support/payins';
import { asNewUser } from '@support/sessions';

test.describe('Pay-ins API — contract checks', () => {
  test('POST /payins starts a payment that matches the Payin schema, and GET reads it back', async ({ request }) => {
    const { payerId, headers } = await asNewUser(request);
    const res = await pay(request, aPayment(payerId), headers);
    expect(res.status(), await res.text()).toBe(201);
    expect(res.headers()['idempotent-replayed']).toBe('false');
    const payin = await res.json();
    expect(validateAgainst('Payin', payin)).toEqual([]);
    expect(payin).toMatchObject({ ...aPayment(payerId), status: 'CREATED' });

    const read = await request.get(`/payins/${payin.id}`, { headers });
    expect(read.status()).toBe(200);
    expect(await read.json()).toEqual(payin);
  });

  test('same key: replayed; same key for another amount, or already used for a payer: 422', async ({ request }) => {
    const [key, payerKey] = [newKey(), newKey()];
    const { payerId, headers } = await asNewUser(request);
    const payment = aPayment(payerId);
    const withKey = { ...headers, 'Idempotency-Key': key };
    const first = await (await pay(request, payment, withKey)).json();
    const replay = await pay(request, payment, withKey);
    expect([replay.status(), replay.headers()['idempotent-replayed']]).toEqual([201, 'true']);
    expect(await replay.json()).toEqual(first);

    await request.post('/users', {
      headers: { 'Idempotency-Key': payerKey },
      data: { firstName: 'A', lastName: 'B', email: 'a@example.com' },
    });
    for (const refused of [
      await pay(request, { ...payment, amount: { value: 1, currency: 'EUR' } }, withKey),
      await pay(request, payment, { ...headers, 'Idempotency-Key': payerKey }),
    ]) {
      expect(refused.status()).toBe(422);
      expect((await refused.json()).code).toBe('IDEMPOTENCY_KEY_REUSED');
    }
  });

  test('unknown payer: 422 PAYER_NOT_FOUND; no key: 400; unknown pay-in: 404', async ({ request }) => {
    const { headers } = await asNewUser(request);
    const unknown = await pay(request, aPayment('usr_000000000000'), headers);
    const noKey = await request.post('/payins', { headers, data: aPayment('usr_000000000000') });
    const missing = await request.get('/payins/pay_000000000000', { headers });
    for (const [res, status, code] of [
      [unknown, 422, 'PAYER_NOT_FOUND'],
      [noKey, 400, 'IDEMPOTENCY_KEY_REQUIRED'],
      [missing, 404, 'NOT_FOUND'],
    ] as const) {
      const body = await res.json();
      expect([res.status(), body.code]).toEqual([status, code]);
      expect(validateAgainst('Error', body)).toEqual([]);
    }
  });

  for (const [what, changes] of [
    ['0 cent', { amount: { value: 0, currency: 'EUR' } }],
    ['1 000 001 cents', { amount: { value: 1_000_001, currency: 'EUR' } }],
    ['a decimal amount', { amount: { value: 25.5, currency: 'EUR' } }],
    ['an amount as text', { amount: { value: '2500', currency: 'EUR' } }],
    ['an unknown currency', { amount: { value: 2500, currency: 'TND' } }],
    ['no amount', { amount: undefined }],
    ['card data', { cardNumber: '4970107111111119' }],
    ['a script as return address', { returnUrl: 'javascript:alert(1)' }],
    ['a return address of 221 characters', { returnUrl: `https://a.co/${'x'.repeat(208)}` }],
  ] as const) {
    test(`refuses ${what} with 400`, async ({ request }) => {
      const { payerId, headers } = await asNewUser(request);
      const res = await pay(request, { ...aPayment(payerId), ...changes }, headers);
      expect(res.status()).toBe(400);
      expect((await res.json()).code).toBe('VALIDATION_ERROR');
    });
  }

  for (const value of [1, 1_000_000]) {
    test(`accepts the limit of ${value} cents`, async ({ request }) => {
      const { payerId, headers } = await asNewUser(request);
      const payment = { ...aPayment(payerId), amount: { value, currency: 'GBP' } };
      expect((await pay(request, payment, headers)).status()).toBe(201);
    });
  }

  test('two payments of one payer have their own Mangopay pay-in', async ({ request }) => {
    const { payerId, headers } = await asNewUser(request);
    const pays = async () => (await pay(request, aPayment(payerId), headers)).json();
    expect((await pays()).providerPayinId).not.toBe((await pays()).providerPayinId);
  });
});
