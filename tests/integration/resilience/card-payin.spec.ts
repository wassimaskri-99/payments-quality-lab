import { type APIRequestContext, expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { validateAgainst } from '@support/contract';
import { eventSchemaErrors, hookUrl } from '@support/events';
import { newKey } from '@support/keys';
import { aPayment, newPayer, newPayin, pay } from '@support/payins';
import { faults, payinCalls, payinIs, payinReads, PAYINS_PATH, resetWireMock } from '@support/wiremock';

const DATE = 1_765_980_000;
const notify = (request: APIRequestContext, type: string, resourceId: string, date = DATE) =>
  request.get(hookUrl({ EventType: type, RessourceId: resourceId, Date: date }));
const statusOf = async (request: APIRequestContext, id: string) =>
  ((await (await request.get(`/payins/${id}`)).json()) as { status: string }).status;
const publishedFor = async (request: APIRequestContext, key: string) =>
  (
    (await (await request.get('/__test/published')).json()) as {
      key: string;
      headers: Record<string, string>;
      value: { payin?: object };
    }[]
  ).filter(e => e.key === key);

test.describe('Card pay-in, with Mangopay', () => {
  test.beforeEach(resetWireMock);

  test('Mangopay gets our amount, wallet and payer; never a second pay-in for one key', async ({ request }) => {
    const payment = aPayment(await newPayer(request));
    const key = newKey();
    const results = await Promise.all([1, 2, 3].map(() => pay(request, payment, { 'Idempotency-Key': key })));
    expect(results.map(r => r.status())).toEqual([201, 201, 201]);
    const calls = await payinCalls();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({
      CreditedWalletId: 'wlt_m_platform',
      DebitedFunds: { Currency: 'EUR', Amount: 2500 },
      ReturnURL: payment.returnUrl,
    });
  });

  for (const [Status, extra, seen] of [
    ['SUCCEEDED', {}, {}],
    ['FAILED', { ResultCode: '101101' }, { failureCode: '101101' }],
  ] as const) {
    test(`${Status}, confirmed by Mangopay: GET /payins shows it, one event with the amount and the creation id`, async ({
      request,
    }) => {
      const requestId = randomUUID();
      const payin = await newPayin(request, { 'X-Request-Id': requestId });
      await payinIs(payin, { Status, ...extra });
      const accepted = await notify(request, `PAYIN_NORMAL_${Status}`, payin.providerPayinId);
      expect([accepted.status(), await accepted.json()]).toEqual([200, { status: 'published' }]);

      const after = await (await request.get(`/payins/${payin.id}`)).json();
      expect(after).toMatchObject({ status: Status, ...seen });
      expect(validateAgainst('Payin', after)).toEqual([]);

      await expect.poll(async () => (await publishedFor(request, payin.providerPayinId)).length).toBe(1);
      const [event] = await publishedFor(request, payin.providerPayinId);
      expect(eventSchemaErrors(event!.value)).toEqual([]);
      expect(event!.value.payin).toEqual({ payinId: payin.id, status: Status, amount: payin.amount });
      expect(event!.headers['x-request-id']).toBe(requestId);

      const again = await notify(request, `PAYIN_NORMAL_${Status}`, payin.providerPayinId);
      expect(await again.json()).toEqual({ status: 'duplicate' });
    });
  }

  test('a forged notification changes nothing: Mangopay is asked and says CREATED, or another amount', async ({
    request,
  }) => {
    const payin = await newPayin(request);
    await payinIs(payin, { Status: 'CREATED' });
    const forged = await notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId);
    expect(forged.status()).toBe(502);
    expect(validateAgainst('Error', await forged.json())).toEqual([]);
    await payinIs({ ...payin, amount: { value: 1, currency: 'EUR' } }, { Status: 'SUCCEEDED' });
    expect((await notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId)).status()).toBe(502);
    expect(await payinReads(payin.providerPayinId)).toHaveLength(2);
    expect(await statusOf(request, payin.id)).toBe('CREATED');
    expect(await publishedFor(request, payin.providerPayinId)).toEqual([]);

    await payinIs(payin, { Status: 'SUCCEEDED' });
    expect((await notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId)).status()).toBe(200);
    expect(await statusOf(request, payin.id)).toBe('SUCCEEDED');
  });

  test('a result is final: a later FAILED does not undo SUCCEEDED', async ({ request }) => {
    const payin = await newPayin(request);
    await payinIs(payin, { Status: 'SUCCEEDED' });
    await notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId);
    await payinIs(payin, { Status: 'FAILED' });
    expect((await notify(request, 'PAYIN_NORMAL_FAILED', payin.providerPayinId, DATE + 1)).status()).toBe(200);
    expect(await statusOf(request, payin.id)).toBe('SUCCEEDED');
  });

  test('SUCCEEDED and FAILED notified at the same time: the pay-in gets the one Mangopay confirms', async ({
    request,
  }) => {
    const payin = await newPayin(request);
    await payinIs(payin, { Status: 'FAILED', ResultCode: '101101' });
    const [succeeded, failed] = await Promise.all([
      notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId),
      notify(request, 'PAYIN_NORMAL_FAILED', payin.providerPayinId),
    ]);
    expect(failed.status()).toBe(200);
    expect(await statusOf(request, payin.id)).toBe('FAILED');
    // read after the result was stored, the other one is accepted, but the event never says that the money came
    expect([200, 502]).toContain(succeeded.status());
    await expect
      .poll(async () => (await publishedFor(request, payin.providerPayinId)).length)
      .toBe(succeeded.status() === 200 ? 2 : 1);
    for (const { value } of await publishedFor(request, payin.providerPayinId)) {
      expect(value.payin).toMatchObject({ payinId: payin.id, status: 'FAILED' });
    }
  });

  test('Mangopay down while creating: 502 with the attempts, then the same key works', async ({ request }) => {
    const payment = aPayment(await newPayer(request));
    const key = newKey();
    await faults.always(503, PAYINS_PATH);
    const failed = await pay(request, payment, { 'Idempotency-Key': key });
    expect([failed.status(), failed.headers()['provider-attempts']]).toEqual([502, '3']);
    await resetWireMock();
    expect((await pay(request, payment, { 'Idempotency-Key': key })).status()).toBe(201);
  });
});
