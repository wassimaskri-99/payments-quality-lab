import { randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, test } from '@playwright/test';
import { eventSchemaErrors, hookUrl } from '@support/events';
import { newKey } from '@support/keys';
import { newPaidPayin, refund } from '@support/payins';
import { asAdmin } from '@support/sessions';
import { faults, refundCalls, refundIs, refundReads, refundsPath, resetWireMock, stub } from '@support/wiremock';

const DATE = 1_766_000_000;
interface Published {
  readonly key: string;
  readonly headers: Record<string, string>;
  readonly value: object;
}
const detailsOf = async (request: APIRequestContext, payinId: string, headers: Record<string, string>) =>
  (await (await request.get(`/admin/payins/${payinId}`, { headers })).json()) as {
    payin: { refundedAmount?: object };
    refunds: { status: string; providerRefundId?: string }[];
  };

test.describe('Refund, with Mangopay', () => {
  test.beforeEach(resetWireMock);

  test('Mangopay gets the payer, the amount and no fee, with a key it accepts and our X-Request-Id', async ({
    request,
  }) => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    const requestId = randomUUID();
    await refund(request, payin.id, 1000, { ...headers, 'X-Request-Id': requestId });
    const [call, ...others] = await refundCalls(payin.providerPayinId);
    expect(others).toEqual([]);
    expect(JSON.parse(call!.body)).toMatchObject({
      AuthorId: expect.stringMatching(/^user_m_/),
      DebitedFunds: { Currency: 'EUR', Amount: 1000 },
      Fees: { Currency: 'EUR', Amount: 0 },
    });
    expect(call!.headers['Idempotency-Key']).toMatch(/^[A-Za-z0-9-]{16,36}$/);
    expect(call!.headers['X-Request-Id']).toBe(requestId);
  });

  test('two refunds of the same amount are two refunds for Mangopay: another key each', async ({ request }) => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    for (let i = 0; i < 2; i++) expect((await refund(request, payin.id, 1000, headers)).status()).toBe(201);
    const keys = (await refundCalls(payin.providerPayinId)).map(call => call.headers['Idempotency-Key']);
    expect(new Set(keys).size).toBe(2);
  });

  test('done at Mangopay but answered too late: the retry carries the same key and finds the same refund', async ({
    request,
  }) => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    const Resource = { Id: `refund_m_${randomUUID()}`, Status: 'SUCCEEDED' };
    await faults.processedOnce(1500, { StatusCode: '200', Resource }, refundsPath(payin.providerPayinId));
    const res = await refund(request, payin.id, 1000, headers);
    expect(await res.json()).toMatchObject({ status: 'SUCCEEDED', providerRefundId: Resource.Id });
    const keys = (await refundCalls(payin.providerPayinId)).map(call => call.headers['Idempotency-Key']);
    expect(keys).toEqual([keys[0], keys[0]]);
  });

  for (const [what, fault] of [
    ['always 503', (path: string) => faults.always(503, path)],
    ['a body that never ends', (path: string) => faults.stalledBody(4000, 'POST', path)],
    ['a 200 without an id', (path: string) => faults.alwaysAnswers('{}', path)],
    ['a token refused twice', (path: string) => faults.always(401, path)],
  ] as const) {
    test(`Mangopay: ${what}: 201 CREATED, the amount stays reserved, the same key asks nothing more`, async ({
      request,
    }) => {
      const { payin } = await newPaidPayin(request);
      const { headers } = await asAdmin(request);
      const withKey = { ...headers, 'Idempotency-Key': newKey() };
      await fault(refundsPath(payin.providerPayinId));
      const res = await refund(request, payin.id, 2000, withKey);
      const made = await res.json();
      expect([res.status(), made.status]).toEqual([201, 'CREATED']);
      const asked = (await refundCalls(payin.providerPayinId)).length;

      await resetWireMock();
      expect((await refund(request, payin.id, 501, headers)).status()).toBe(422);
      expect(await (await refund(request, payin.id, 2000, withKey)).json()).toEqual(made);
      expect(await refundCalls(payin.providerPayinId)).toEqual([]);
      expect(asked).toBeGreaterThan(0);
      expect((await detailsOf(request, payin.id, headers)).payin).not.toHaveProperty('refundedAmount');
    });
  }

  test('still running at Mangopay, then notified: 502 while it does not confirm, then stored with one event', async ({
    request,
  }) => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    const Id = `refund_m_${randomUUID()}`;
    await faults.alwaysAnswers(JSON.stringify({ Id, Status: 'CREATED' }), refundsPath(payin.providerPayinId));
    const requestId = randomUUID();
    const made = await (await refund(request, payin.id, 1000, { ...headers, 'X-Request-Id': requestId })).json();
    expect(made).toMatchObject({ status: 'CREATED', providerRefundId: Id });

    const notify = (Date: number, EventType = 'PAYIN_REFUND_SUCCEEDED') =>
      request.get(hookUrl({ EventType, RessourceId: Id, Date }));
    const published = async () =>
      ((await (await request.get('/__test/published')).json()) as Published[]).filter(e => e.key === Id);
    await refundIs(made, payin, { Status: 'CREATED' });
    expect((await notify(DATE)).status()).toBe(502);
    await refundIs({ ...made, amount: { value: 1, currency: 'EUR' } }, payin, { Status: 'SUCCEEDED' });
    expect((await notify(DATE)).status()).toBe(502);
    expect((await detailsOf(request, payin.id, headers)).refunds).toEqual([made]);
    expect(await published()).toEqual([]);

    await refundIs(made, payin, { Status: 'SUCCEEDED' });
    const accepted = await Promise.all([notify(DATE), notify(DATE), notify(DATE + 1)]);
    expect(accepted.map(r => r.status())).toEqual([200, 200, 200]);
    const { refunds, payin: after } = await detailsOf(request, payin.id, headers);
    expect(refunds).toMatchObject([{ id: made.id, status: 'SUCCEEDED' }]);
    expect(after.refundedAmount).toEqual({ value: 1000, currency: 'EUR' });
    await expect.poll(async () => (await published()).length).toBe(1);
    const [event] = await published();
    expect(eventSchemaErrors(event!.value)).toEqual([]);
    expect(event!.value).toMatchObject({
      payin: { payinId: payin.id, status: 'SUCCEEDED' },
      refund: { refundId: made.id, status: 'SUCCEEDED', amount: made.amount },
    });
    expect(event!.headers['x-request-id']).toBe(requestId);
  });

  test('the answers to two refunds of the same amount are lost, then one is notified: this one only, with one event', async ({
    request,
  }) => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    await faults.alwaysAnswers('{}', refundsPath(payin.providerPayinId));
    const lost: { id: string; status: string; amount: { value: number; currency: string } }[] = [];
    for (let i = 0; i < 2; i++) lost.push(await (await refund(request, payin.id, 1000, headers)).json());
    expect(lost.map(({ status }) => status)).toEqual(['CREATED', 'CREATED']);
    const [first, twin] = lost;
    const tags = (await refundCalls(payin.providerPayinId)).map(call => (JSON.parse(call.body) as { Tag: string }).Tag);
    const Tag = tags.find(tag => tag.includes(twin!.id))!;

    const providerRefundId = `refund_m_${randomUUID()}`;
    const url = hookUrl({ EventType: 'PAYIN_REFUND_SUCCEEDED', RessourceId: providerRefundId, Date: DATE });
    expect((await request.get(url)).status()).toBe(502); // Mangopay does not know it: forged
    await refundIs({ providerRefundId, amount: twin!.amount }, payin, { Status: 'SUCCEEDED', Tag });
    const accepted = await Promise.all([request.get(url), request.get(url), request.get(url)]);
    expect(accepted.map(res => res.status())).toEqual([200, 200, 200]);

    const { refunds, payin: after } = await detailsOf(request, payin.id, headers);
    const statuses = Object.fromEntries((refunds as { id: string; status: string }[]).map(r => [r.id, r.status]));
    expect(statuses).toEqual({ [first!.id]: 'CREATED', [twin!.id]: 'SUCCEEDED' });
    expect(after.refundedAmount).toEqual({ value: 1000, currency: 'EUR' });
    // the relay of the outbox publishes after the answer
    const published = async () =>
      ((await (await request.get('/__test/published')).json()) as Published[]).filter(
        ({ key }) => key === providerRefundId,
      );
    await expect.poll(async () => (await published()).length).toBe(1);
  });

  test('an unknown refund is read once per notification, even when Mangopay is down: 502, 504', async ({ request }) => {
    const id = `refund_m_${randomUUID()}`;
    const url = hookUrl({ EventType: 'PAYIN_REFUND_FAILED', RessourceId: id, Date: DATE });
    const path = `/v2.01/[^/]+/refunds/${id}`;
    await stub({ priority: 1, request: { method: 'GET', urlPathPattern: path }, response: { status: 503 } });
    const down = await request.get(url);
    expect([down.status(), (await down.json()).code]).toEqual([502, 'PROVIDER_UNAVAILABLE']);
    expect(await refundReads(id)).toHaveLength(1);
    await resetWireMock();
    await faults.stalledBody(4000, 'GET', path);
    const late = await request.get(url);
    expect([late.status(), (await late.json()).code]).toEqual([504, 'PROVIDER_TIMEOUT']);
    expect(await refundReads(id)).toHaveLength(1);
  });

  test('Mangopay refuses (400): one call, FAILED, and the amount can be refunded again', async ({ request }) => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    await faults.always(400, refundsPath(payin.providerPayinId));
    expect(await (await refund(request, payin.id, 2500, headers)).json()).toMatchObject({ status: 'FAILED' });
    expect(await refundCalls(payin.providerPayinId)).toHaveLength(1);
    await resetWireMock();
    expect(await (await refund(request, payin.id, 2500, headers)).json()).toMatchObject({ status: 'SUCCEEDED' });
    expect((await detailsOf(request, payin.id, headers)).refunds.map(r => r.status).sort()).toEqual([
      'FAILED',
      'SUCCEEDED',
    ]);
  });

  test('20 simultaneous refunds of 2.00 on 25.00: 12 reach Mangopay', async ({ request }) => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    const answers = await Promise.all(Array.from({ length: 20 }, () => refund(request, payin.id, 200, headers)));
    const statuses = answers.map(r => r.status());
    expect([statuses.filter(s => s === 201).length, statuses.filter(s => s === 422).length]).toEqual([12, 8]);
    expect(await refundCalls(payin.providerPayinId)).toHaveLength(12);
    const { payin: after } = await detailsOf(request, payin.id, headers);
    expect(after.refundedAmount).toEqual({ value: 2400, currency: 'EUR' });
  });
});
