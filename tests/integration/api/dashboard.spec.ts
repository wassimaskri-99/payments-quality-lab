import { expect, test } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newPaidPayin, refund } from '@support/payins';
import { asAdmin } from '@support/sessions';

interface Totals {
  readonly currency: string;
  readonly succeeded: { readonly count: number; readonly value: number };
  readonly refunded: { readonly count: number; readonly value: number };
}

test.describe('GET /admin/dashboard — contract checks', { tag: '@test-session' }, () => {
  test('a paid pay-in and its refund are in the last 24 hours', async ({ request }) => {
    const { headers } = await asAdmin(request);
    const read = async () => {
      const res = await request.get('/admin/dashboard', { headers });
      expect(res.status(), await res.text()).toBe(200);
      const dashboard = await res.json();
      expect(validateAgainst('Dashboard', dashboard)).toEqual([]);
      const eur = (dashboard.totals as Totals[]).find(t => t.currency === 'EUR');
      return { succeeded: eur?.succeeded.value ?? 0, refunded: eur?.refunded.value ?? 0 };
    };
    const before = await read();
    const { payin } = await newPaidPayin(request, 2500);
    await refund(request, payin.id, 1000, headers);
    expect(await read()).toEqual({ succeeded: before.succeeded + 2500, refunded: before.refunded + 1000 });
  });

  for (const query of [
    'from=yesterday',
    'day=2026-12-25',
    'from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z',
    'from=2026-01-01T00:00:00Z&to=2026-12-01T00:00:00Z',
  ]) {
    test(`?${query}: 400`, async ({ request }) => {
      const res = await request.get(`/admin/dashboard?${query}`, await asAdmin(request));
      expect([res.status(), (await res.json()).code]).toEqual([400, 'VALIDATION_ERROR']);
    });
  }
});
