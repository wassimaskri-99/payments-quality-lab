import { expect, test } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { aPayment, newPayer, newPayin, pay } from '@support/payins';

test.describe('Pay-ins API — contract checks', () => {
  test('POST /payins starts a payment that matches the Payin schema, and GET reads it back', async ({ request }) => {
    const payerId = await newPayer(request);
    const res = await pay(request, aPayment(payerId));
    expect(res.status(), await res.text()).toBe(201);
    expect(res.headers()['idempotent-replayed']).toBe('false');
    const payin = await res.json();
    expect(validateAgainst('Payin', payin)).toEqual([]);
    expect(payin).toMatchObject({ ...aPayment(payerId), status: 'CREATED' });

    const read = await request.get(`/payins/${payin.id}`);
    expect(read.status()).toBe(200);
    expect(await read.json()).toEqual(payin);
  });

  test('same key: replayed; same key for another amount, or already used for a payer: 422', async ({ request }) => {
    const [key, payerKey] = [newKey(), newKey()];
    const payment = aPayment(await newPayer(request));
    const first = await (await pay(request, payment, { 'Idempotency-Key': key })).json();
    const replay = await pay(request, payment, { 'Idempotency-Key': key });
    expect([replay.status(), replay.headers()['idempotent-replayed']]).toEqual([201, 'true']);
    expect(await replay.json()).toEqual(first);

    await request.post('/users', {
      headers: { 'Idempotency-Key': payerKey },
      data: { firstName: 'A', lastName: 'B', email: 'a@example.com' },
    });
    for (const refused of [
      await pay(request, { ...payment, amount: { value: 1, currency: 'EUR' } }, { 'Idempotency-Key': key }),
      await pay(request, payment, { 'Idempotency-Key': payerKey }),
    ]) {
      expect(refused.status()).toBe(422);
      expect((await refused.json()).code).toBe('IDEMPOTENCY_KEY_REUSED');
    }
  });

  test('unknown payer: 422 PAYER_NOT_FOUND; no key: 400; unknown pay-in: 404', async ({ request }) => {
    const unknown = await pay(request, aPayment('usr_000000000000'));
    const noKey = await request.post('/payins', { data: aPayment('usr_000000000000') });
    const missing = await request.get('/payins/pay_000000000000');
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
      const res = await pay(request, { ...aPayment('usr_000000000000'), ...changes });
      expect(res.status()).toBe(400);
      expect((await res.json()).code).toBe('VALIDATION_ERROR');
    });
  }

  for (const value of [1, 1_000_000]) {
    test(`accepts the limit of ${value} cents`, async ({ request }) => {
      const payment = { ...aPayment(await newPayer(request)), amount: { value, currency: 'GBP' } };
      expect((await pay(request, payment)).status()).toBe(201);
    });
  }

  test('two payments of one payer have their own Mangopay pay-in', async ({ request }) => {
    const [a, b] = [await newPayin(request), await newPayin(request)];
    expect(a.providerPayinId).not.toBe(b.providerPayinId);
  });
});
