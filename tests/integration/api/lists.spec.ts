import { type APIRequestContext, expect, test } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { aPayment, newPayin, pay, type PayinBody } from '@support/payins';
import { asAdmin, asNewUser, type SignedIn } from '@support/sessions';

interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
}
interface Summary {
  readonly payin: PayinBody;
  readonly payer: { readonly id: string };
}
const get = async <T>(request: APIRequestContext, path: string, { headers }: SignedIn, params = {}) => {
  const res = await request.get(path, { headers, params });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as T;
};

test.describe('Lists — contract checks', { tag: '@test-session' }, () => {
  test('GET /payins: the pay-ins of the payer, page after page, each as GET /payins/{id} shows it', async ({
    request,
  }) => {
    const user = await asNewUser(request);
    const paid: PayinBody[] = [];
    for (let i = 0; i < 3; i++) paid.unshift(await (await pay(request, aPayment(user.payerId), user.headers)).json());
    await newPayin(request); // of somebody else
    const first = await get<Page<PayinBody>>(request, '/payins', user, { limit: '2', status: 'CREATED' });
    expect(validateAgainst('PayinPage', first)).toEqual([]);
    expect(first.nextCursor).toBeDefined();
    const second = await get<Page<PayinBody>>(request, '/payins', user, { cursor: first.nextCursor });
    expect(second).not.toHaveProperty('nextCursor');
    const byId = (a: PayinBody, b: PayinBody) => a.id.localeCompare(b.id); // two of them can have the same millisecond
    expect([...first.items, ...second.items].sort(byId)).toEqual([...paid].sort(byId));
    expect(await get(request, '/payins', user, { status: 'FAILED' })).toEqual({ items: [] });
    expect(await get(request, '/payins', await asAdmin(request))).toEqual({ items: [] });
  });

  test('GET /admin/payins: filters combined, each pay-in with its payer; GET /admin/payins/{id}: and its refunds', async ({
    request,
  }) => {
    const [{ payin, owner }, admin] = [await newPayin(request), await asAdmin(request)];
    const filters = {
      id: payin.providerPayinId,
      payerId: owner.payerId,
      status: 'CREATED',
      currency: 'EUR',
      minAmount: '2500',
      maxAmount: '2500',
      createdFrom: '2026-01-01T00:00:00+01:00',
      createdTo: '9999-12-31T23:59:59.999Z',
      limit: '100',
    };
    const page = await get<Page<Summary>>(request, '/admin/payins', admin, filters);
    expect(validateAgainst('AdminPayinPage', page)).toEqual([]);
    const payer = await get(request, `/users/${owner.payerId}`, admin);
    expect(page).toEqual({ items: [{ payin, payer }] });
    for (const other of [{ status: 'FAILED' }, { minAmount: '2501' }, { createdTo: '2026-01-01T00:00:00Z' }]) {
      expect(await get(request, '/admin/payins', admin, { ...filters, ...other })).toEqual({ items: [] });
    }

    const details = await get(request, `/admin/payins/${payin.id}`, admin);
    expect(validateAgainst('AdminPayin', details)).toEqual([]);
    expect(details).toEqual({ payin, payer, refunds: [] });
    const unknown = await request.get('/admin/payins/pay_000000000000', { headers: admin.headers });
    expect([unknown.status(), (await unknown.json()).code]).toEqual([404, 'NOT_FOUND']);
  });

  test('GET /admin/payers: the newest first, page after page, or one by its id', async ({ request }) => {
    const [first, second] = [await asNewUser(request), await asNewUser(request)];
    const admin = await asAdmin(request);
    const page = await get<Page<{ id: string }>>(request, '/admin/payers', admin, { limit: '1' });
    expect(validateAgainst('UserPage', page)).toEqual([]);
    const next = await get<Page<{ id: string }>>(request, '/admin/payers', admin, {
      limit: '1',
      cursor: page.nextCursor,
    });
    expect([...page.items, ...next.items].map(p => p.id).sort()).toEqual([first.payerId, second.payerId].sort());
    const one = await get<Page<{ id: string }>>(request, '/admin/payers', admin, { id: first.payerId });
    expect(one.items.map(p => p.id)).toEqual([first.payerId]);
  });

  for (const [path, query] of [
    ['/payins', 'payerId=usr_0123456789ab'], // unknown for this list: not ignored in silence
    ['/payins', 'status=PAID'],
    ['/payins', 'status=CREATED&status=FAILED'],
    ['/payins', 'limit=0'],
    ['/payins', 'limit=101'],
    ['/payins', 'limit=ten'],
    ['/payins', 'cursor=b3BhcXVl'],
    ['/payins', 'cursor=é'],
    ['/admin/payins', 'email=ada@example.com'],
    ['/admin/payins', 'minAmount=0'],
    ['/admin/payins', 'maxAmount=10.5'],
    ['/admin/payins', 'currency=TND'],
    ['/admin/payins', 'createdFrom=yesterday'],
    ['/admin/payins', 'createdFrom=2026-02-30T00:00:00Z'],
    ['/admin/payins', 'createdTo=2016-12-31T23:59:60Z'], // a real leap second, which a Date cannot hold
    ['/admin/payins', 'refundStatus=DONE'],
    ['/admin/payins', 'cursor=b3BhcXVl'],
    ['/admin/payers', 'id=ada'],
    ['/admin/payers', 'limit=1&limit=2'],
    ['/admin/payers', 'name=Ada'],
  ] as const) {
    test(`GET ${path}?${query}: 400, without repeating it`, async ({ request }) => {
      const { headers } = await asAdmin(request);
      const caller = path === '/payins' ? (await asNewUser(request)).headers : headers;
      const res = await request.get(`${path}?${encodeURI(query)}`, { headers: caller });
      expect(res.status(), await res.text()).toBe(400);
      const body = await res.json();
      expect(validateAgainst('Error', body)).toEqual([]);
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(body.message).not.toMatch(/ada|yesterday|b3BhcXVl/i);
    });
  }
});
