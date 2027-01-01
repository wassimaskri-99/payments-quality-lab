import { expect, test } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { newPaidPayin, refund } from '@support/payins';
import { asAdmin } from '@support/sessions';

test.describe('POST /admin/payins/{id}/refunds — contract checks', { tag: '@test-session' }, () => {
  test('a part, then the rest: the pay-in shows what was given back, to its payer too', async ({ request }) => {
    const { payin, owner } = await newPaidPayin(request);
    const { headers, accountId } = await asAdmin(request);
    const res = await refund(request, payin.id, 1000, headers);
    expect(res.status(), await res.text()).toBe(201);
    expect(res.headers()['idempotent-replayed']).toBe('false');
    const first = await res.json();
    expect(validateAgainst('Refund', first)).toEqual([]);
    expect(first).toMatchObject({ payinId: payin.id, status: 'SUCCEEDED', requestedBy: { accountId } });

    const refundedAmount = { value: 1000, currency: 'EUR' };
    const details = await (await request.get(`/admin/payins/${payin.id}`, { headers })).json();
    expect(validateAgainst('AdminPayin', details)).toEqual([]);
    expect(details).toMatchObject({ payin: { status: 'SUCCEEDED', refundedAmount }, refunds: [first] });
    const seen = await (await request.get(`/payins/${payin.id}`, owner)).json();
    expect(seen).toEqual({ ...payin, refundedAmount });
    const listed = await (await request.get('/payins', owner)).json();
    expect(listed.items).toEqual([seen]);

    const second = await (await refund(request, payin.id, 1500, headers)).json();
    const list = await request.get('/admin/payins', { headers, params: { id: payin.id, refundStatus: 'SUCCEEDED' } });
    expect((await list.json()).items).toMatchObject([{ payin: { refundedAmount: { value: 2500 } } }]);
    const after = await (await request.get(`/admin/payins/${payin.id}`, { headers })).json();
    expect(after.refunds.map((r: { id: string }) => r.id)).toEqual(expect.arrayContaining([first.id, second.id]));
  });

  test('each refusal of the contract', async ({ request }) => {
    const { payin } = await newPaidPayin(request);
    const { headers } = await asAdmin(request);
    const withKey = { ...headers, 'Idempotency-Key': newKey() };
    const first = await refund(request, payin.id, 2000, withKey);
    const replay = await refund(request, payin.id, 2000, withKey);
    expect([replay.status(), replay.headers()['idempotent-replayed']]).toEqual([201, 'true']);
    expect(await replay.json()).toEqual(await first.json());
    const noKey = { headers, data: { amount: { value: 1, currency: 'EUR' } } };
    for (const [res, status, code] of [
      [await refund(request, payin.id, 501, headers), 422, 'REFUND_EXCEEDS_PAYIN'],
      [await refund(request, payin.id, 1, headers, 'USD'), 422, 'REFUND_EXCEEDS_PAYIN'],
      [await refund(request, payin.id, 1999, withKey), 422, 'IDEMPOTENCY_KEY_REUSED'],
      [await refund(request, 'pay_000000000000', 1, headers), 404, 'NOT_FOUND'],
      [await refund(request, payin.id, 0, headers), 400, 'VALIDATION_ERROR'],
      [await refund(request, payin.id, 0.5, headers), 400, 'VALIDATION_ERROR'],
      [await request.post(`/admin/payins/${payin.id}/refunds`, noKey), 400, 'IDEMPOTENCY_KEY_REQUIRED'],
    ] as const) {
      const body = await res.json();
      expect([res.status(), body.code]).toEqual([status, code]);
      expect(validateAgainst('Error', body)).toEqual([]);
    }
  });
});
