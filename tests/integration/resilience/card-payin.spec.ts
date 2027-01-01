import { type APIRequestContext, expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { validateAgainst } from '@support/contract';
import { eventSchemaErrors, hookUrl } from '@support/events';
import { newKey } from '@support/keys';
import { aPayment, newPayin, pay } from '@support/payins';
import { asNewUser, type SignedIn } from '@support/sessions';
import {
  faults,
  lookupCalls,
  payinCalls,
  payinIs,
  payinPath,
  payinReads,
  PAYINS_PATH,
  resetWireMock,
  stub,
} from '@support/wiremock';

const DATE = 1_765_980_000;
const notify = (request: APIRequestContext, type: string, resourceId: string, date = DATE) =>
  request.get(hookUrl({ EventType: type, RessourceId: resourceId, Date: date }));
const read = async (request: APIRequestContext, id: string, { headers }: SignedIn) =>
  (await request.get(`/payins/${id}`, { headers })).json();
const statusOf = async (request: APIRequestContext, id: string, owner: SignedIn) =>
  ((await read(request, id, owner)) as { status: string }).status;
const publishedFor = async (request: APIRequestContext, key: string) =>
  (
    (await (await request.get('/__test/published')).json()) as {
      key: string;
      headers: Record<string, string>;
      value: { type: string; payin?: object };
    }[]
  ).filter(e => e.key === key);
/** Waits until the relay has nothing left to publish: then what is not published never will be. */
const relayed = (request: APIRequestContext) =>
  expect
    .poll(async () => ((await (await request.get('/__test/outbox')).json()) as { pending: number }).pending)
    .toBe(0);

test.describe('Card pay-in, with Mangopay', () => {
  test.beforeEach(resetWireMock);

  test('Mangopay gets our amount, wallet and payer; never a second pay-in for one key', async ({ request }) => {
    const owner = await asNewUser(request);
    const payment = aPayment(owner.payerId);
    const key = newKey();
    const results = await Promise.all(
      [1, 2, 3].map(() => pay(request, payment, { ...owner.headers, 'Idempotency-Key': key })),
    );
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
      const { payin, owner } = await newPayin(request, { 'X-Request-Id': requestId });
      await payinIs(payin, { Status, ...extra });
      const accepted = await notify(request, `PAYIN_NORMAL_${Status}`, payin.providerPayinId);
      expect([accepted.status(), await accepted.json()]).toEqual([200, { status: 'published' }]);

      const after = await read(request, payin.id, owner);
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
    const { payin, owner } = await newPayin(request);
    await payinIs(payin, { Status: 'CREATED' });
    const forged = await notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId);
    expect(forged.status()).toBe(502);
    expect(validateAgainst('Error', await forged.json())).toEqual([]);
    await payinIs({ ...payin, amount: { value: 1, currency: 'EUR' } }, { Status: 'SUCCEEDED' });
    expect((await notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId)).status()).toBe(502);
    expect(await payinReads(payin.providerPayinId)).toHaveLength(2);
    expect(await statusOf(request, payin.id, owner)).toBe('CREATED');
    expect(await publishedFor(request, payin.providerPayinId)).toEqual([]);

    await payinIs(payin, { Status: 'SUCCEEDED' });
    expect((await notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId)).status()).toBe(200);
    expect(await statusOf(request, payin.id, owner)).toBe('SUCCEEDED');
  });

  test('a result is final: a later FAILED does not undo SUCCEEDED, and no event tells it', async ({ request }) => {
    const { payin, owner } = await newPayin(request);
    await payinIs(payin, { Status: 'SUCCEEDED' });
    await notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId);
    await payinIs(payin, { Status: 'FAILED' });
    const later = await notify(request, 'PAYIN_NORMAL_FAILED', payin.providerPayinId, DATE + 1);
    expect([later.status(), await later.json()]).toEqual([200, { status: 'duplicate' }]);
    expect(await statusOf(request, payin.id, owner)).toBe('SUCCEEDED');
    await relayed(request);
    const events = await publishedFor(request, payin.providerPayinId);
    expect(events.map(e => e.value.type)).toEqual(['PAYIN_NORMAL_SUCCEEDED']);
  });

  for (const [label, answer] of [
    ['invalid JSON', '{"Id":"payin_m_'],
    ['no Id', '{"RedirectURL":"https://pay.example.com/1"}'],
    ['no page to go to', '{"Id":"payin_m_1"}'],
  ] as const) {
    test(`Mangopay 200 with ${label}: 502 PROVIDER_UNAVAILABLE, no pay-in kept, the same key works later`, async ({
      request,
    }) => {
      const owner = await asNewUser(request);
      const payment = aPayment(owner.payerId);
      const headers = { ...owner.headers, 'Idempotency-Key': newKey() };
      await faults.alwaysAnswers(answer, PAYINS_PATH);
      const res = await pay(request, payment, headers);
      expect([res.status(), (await res.json()).code]).toEqual([502, 'PROVIDER_UNAVAILABLE']);
      await resetWireMock();
      const retry = await pay(request, payment, headers);
      expect([retry.status(), retry.headers()['idempotent-replayed']]).toEqual([201, 'false']);
    });
  }

  test('Mangopay 200 whose body never ends while creating: 504 PROVIDER_TIMEOUT, never 500', async ({ request }) => {
    const owner = await asNewUser(request);
    const payment = aPayment(owner.payerId);
    await faults.stalledBody(4000, 'POST', PAYINS_PATH);
    const res = await pay(request, payment, owner.headers);
    expect([res.status(), (await res.json()).code]).toEqual([504, 'PROVIDER_TIMEOUT']);
    expect(res.headers()['provider-attempts']).toBe('3');
  });

  for (const [label, fault, expected] of [
    [
      'is an HTML page',
      (path: string) => faults.alwaysAnswers('<html></html>', path, 'GET'),
      [502, 'PROVIDER_UNAVAILABLE'],
    ],
    ['never ends', (path: string) => faults.stalledBody(4000, 'GET', path), [504, 'PROVIDER_TIMEOUT']],
  ] as const) {
    test(`a notification while the pay-in read at Mangopay ${label}: ${expected.join(' ')}, accepted later`, async ({
      request,
    }) => {
      const { payin, owner } = await newPayin(request);
      await fault(payinPath(payin.providerPayinId));
      const refused = await notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId);
      expect([refused.status(), (await refused.json()).code]).toEqual(expected);
      expect(await payinReads(payin.providerPayinId)).toHaveLength(3);
      expect(await statusOf(request, payin.id, owner)).toBe('CREATED');

      await resetWireMock();
      await payinIs(payin, { Status: 'SUCCEEDED' });
      const accepted = await notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId);
      expect([accepted.status(), await accepted.json()]).toEqual([200, { status: 'published' }]);
    });
  }

  test('every try of a pay-in carries the same key, in the format Mangopay accepts; another request, another key', async ({
    request,
  }) => {
    const owner = await asNewUser(request);
    const payment = aPayment(owner.payerId);
    const headers = { ...owner.headers, 'Idempotency-Key': `client_key_${newKey()}`.padEnd(64, '_') };
    const keysSent = async () => (await payinCalls()).map(call => call.headers['Idempotency-Key']);
    await faults.always(503, PAYINS_PATH);
    expect((await pay(request, payment, headers)).status()).toBe(502);
    const [key, ...retries] = await keysSent();
    expect(key).toMatch(/^[A-Za-z0-9-]{16,36}$/);
    expect(retries).toEqual([key, key]);

    await resetWireMock();
    expect((await pay(request, payment, headers)).status()).toBe(201);
    expect((await pay(request, payment, owner.headers)).status()).toBe(201);
    const [again, other] = await keysSent();
    expect(again).toBe(key);
    expect(other).not.toBe(key);
  });

  test('created at Mangopay but answered too late: the retry gets 409 and finds the same pay-in', async ({
    request,
  }) => {
    const owner = await asNewUser(request);
    const payment = aPayment(owner.payerId);
    const Resource = { Id: `payin_m_${randomUUID()}`, RedirectURL: 'https://pay.example.com/already-created' };
    await faults.processedOnce(1500, { StatusCode: '200', Resource }, PAYINS_PATH);
    const res = await pay(request, payment, owner.headers);
    expect(res.status(), await res.text()).toBe(201);
    expect(await res.json()).toMatchObject({ providerPayinId: Resource.Id, redirectUrl: Resource.RedirectURL });
    const calls = await payinCalls();
    expect(calls).toHaveLength(2);
    const [lookup, ...others] = await lookupCalls();
    expect(others).toEqual([]);
    expect(lookup!.url).toContain(`/responses/${calls[0]!.headers['Idempotency-Key']}`);
  });

  test('SUCCEEDED and FAILED notified at the same time: the pay-in gets the one Mangopay confirms', async ({
    request,
  }) => {
    const { payin, owner } = await newPayin(request);
    await payinIs(payin, { Status: 'FAILED', ResultCode: '101101' });
    const [succeeded, failed] = await Promise.all([
      notify(request, 'PAYIN_NORMAL_SUCCEEDED', payin.providerPayinId),
      notify(request, 'PAYIN_NORMAL_FAILED', payin.providerPayinId),
    ]);
    expect(failed.status()).toBe(200);
    expect(await statusOf(request, payin.id, owner)).toBe('FAILED');
    // read after the result was stored, the other one is a duplicate: no event ever says that the money came
    expect([200, 502]).toContain(succeeded.status());
    if (succeeded.status() === 200) expect(await succeeded.json()).toEqual({ status: 'duplicate' });
    await relayed(request);
    const events = await publishedFor(request, payin.providerPayinId);
    expect(events.map(e => e.value)).toMatchObject([
      { type: 'PAYIN_NORMAL_FAILED', payin: { payinId: payin.id, status: 'FAILED' } },
    ]);
  });

  test('the result is notified before the pay-in is stored (its creation answer was late): the pay-in still gets it', async ({
    request,
  }) => {
    const owner = await asNewUser(request);
    const payment = aPayment(owner.payerId);
    const early = { providerPayinId: `payin_m_${randomUUID()}`, amount: payment.amount };
    await payinIs(early, { Status: 'FAILED', ResultCode: '101109' });
    const notified = () => notify(request, 'PAYIN_NORMAL_FAILED', early.providerPayinId);
    const first = await notified();

    const RedirectURL = 'http://127.0.0.1/secure-mode/early';
    await stub({
      priority: 1,
      request: { method: 'POST', urlPathPattern: PAYINS_PATH },
      response: {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        jsonBody: { Id: early.providerPayinId, Status: 'CREATED', RedirectURL },
      },
    });
    const { id } = (await (await pay(request, payment, owner.headers)).json()) as { id: string };
    if (first.status() !== 200) await notified(); // Mangopay only sends again what was not accepted
    await expect.poll(() => statusOf(request, id, owner)).toBe('FAILED');
  });

  test('that early result cannot be read at Mangopay: one try only, and the creation answers 201', async ({
    request,
  }) => {
    const owner = await asNewUser(request);
    const payment = aPayment(owner.payerId);
    const Id = `payin_m_${randomUUID()}`;
    expect((await notify(request, 'PAYIN_NORMAL_FAILED', Id)).status()).toBe(200);
    await faults.alwaysAnswers(JSON.stringify({ Id, RedirectURL: 'https://pay.example.com/early' }), PAYINS_PATH);
    await stub({
      priority: 1,
      request: { method: 'GET', urlPathPattern: payinPath(Id) },
      response: { status: 503 },
    });
    const res = await pay(request, payment, owner.headers);
    expect(res.status(), await res.text()).toBe(201);
    expect(await res.json()).toMatchObject({ providerPayinId: Id, status: 'CREATED' });
    expect(await payinReads(Id)).toHaveLength(1);
  });

  test('Mangopay down while creating: 502 with the attempts, then the same key works', async ({ request }) => {
    const owner = await asNewUser(request);
    const payment = aPayment(owner.payerId);
    const key = newKey();
    await faults.always(503, PAYINS_PATH);
    const failed = await pay(request, payment, { ...owner.headers, 'Idempotency-Key': key });
    expect([failed.status(), failed.headers()['provider-attempts']]).toEqual([502, '3']);
    await resetWireMock();
    expect((await pay(request, payment, { ...owner.headers, 'Idempotency-Key': key })).status()).toBe(201);
  });
});
