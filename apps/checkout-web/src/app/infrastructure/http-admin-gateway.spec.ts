import { PaymentsClient } from '@checkout-client/client';
import { HttpAdminGateway } from './http-admin-gateway';

const gateway = new HttpAdminGateway(new PaymentsClient('/api'));
const answerWith = (status: number, body: unknown) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status }));
const askedUrl = (fetch: ReturnType<typeof answerWith>) =>
  new URL(String(fetch.mock.calls[0]?.[0]), 'http://shop.example.com');

const createdAt = '2026-12-17T15:00:00.000Z';
const payer = { id: 'usr_1', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', createdAt };
const amount = { value: 2500, currency: 'GBP' };
const payin = {
  id: 'pay_1',
  payerId: 'usr_1',
  amount,
  status: 'SUCCEEDED',
  redirectUrl: 'https://pay/1',
  createdAt,
  updatedAt: createdAt,
};
const refund = {
  id: 'ref_1',
  payinId: 'pay_1',
  amount: { value: 1000, currency: 'GBP' },
  status: 'CREATED',
  requestedBy: { accountId: 'acc_1', email: 'admin@example.com' },
  createdAt,
  updatedAt: createdAt,
};

describe('HttpAdminGateway', () => {
  afterEach(() => vi.restoreAllMocks());

  it('sends the filters as the contract spells them: cents, and whole days of the person', async () => {
    const fetch = answerWith(200, { items: [{ payin, payer: { ...payer, providerUserId: 'user_m_1' } }] });
    const filters = { status: 'SUCCEEDED', currency: 'GBP', minInCents: 1050, maxInCents: 100_000 } as const;
    const days = { fromDay: '2026-12-01', toDay: '2026-12-31' };
    const page = await gateway.searchPayments({ ...filters, ...days }, 'b3Bh');
    expect(page.items).toMatchObject([{ payment: { amountInCents: 2500, currency: 'GBP' }, payer }]);
    const { pathname, searchParams } = askedUrl(fetch);
    expect(pathname).toBe('/api/admin/payins');
    expect(Object.fromEntries(searchParams)).toEqual({
      status: 'SUCCEEDED',
      currency: 'GBP',
      minAmount: '1050',
      maxAmount: '100000',
      createdFrom: new Date(2026, 11, 1).toISOString(),
      createdTo: new Date(2027, 0, 1).toISOString(),
      cursor: 'b3Bh',
    });
  });

  it('asks for larger pages when told to', async () => {
    const fetch = answerWith(200, { items: [] });
    await gateway.searchPayments({ status: 'FAILED' }, undefined, 100);
    expect(Object.fromEntries(askedUrl(fetch).searchParams)).toEqual({ status: 'FAILED', limit: '100' });
  });

  it('asks for nothing more than what is given', async () => {
    const fetch = answerWith(200, { items: [] });
    await gateway.searchPayments({});
    expect(askedUrl(fetch).search).toBe('');
    answerWith(200, { items: [] });
    await gateway.listPayers(undefined);
    expect(String(fetch.mock.calls[1]?.[0])).toBe('/api/admin/payers');
  });

  it('reads one payment with its refunds and who asked for them', async () => {
    const fetch = answerWith(200, { payin, payer, refunds: [refund] });
    expect(await gateway.readPayment('pay_1')).toMatchObject({
      payment: { id: 'pay_1', refundedInCents: 0 },
      payer,
      refunds: [
        { id: 'ref_1', amountInCents: 1000, currency: 'GBP', status: 'CREATED', requestedBy: 'admin@example.com' },
      ],
    });
    expect(askedUrl(fetch).pathname).toBe('/api/admin/payins/pay_1');
  });

  it('asks for a refund with its amount, its currency and its key', async () => {
    const fetch = answerWith(201, refund);
    const order = { paymentId: 'pay_1', amountInCents: 1000, currency: 'GBP' } as const;
    expect(await gateway.refund(order, 'a-key')).toMatchObject({ status: 'CREATED', amountInCents: 1000 });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('/api/admin/payins/pay_1/refunds');
    expect(init).toMatchObject({ method: 'POST', headers: { 'Idempotency-Key': 'a-key' } });
    expect(JSON.parse(String(init?.body))).toEqual({ amount: { value: 1000, currency: 'GBP' } });
  });

  it('reads the dashboard, also without the ledger', async () => {
    const total = { count: 2, value: 5000 };
    const none = { count: 0, abandoned: 0 };
    const from = new Date('2026-12-24T00:00:00.000Z');
    const to = new Date('2026-12-25T00:00:00.000Z');
    const answer = {
      from: from.toISOString(),
      to: to.toISOString(),
      totals: [{ currency: 'EUR', created: total, succeeded: total, failed: total, refunded: total }],
      payinsWithoutResult: none,
      refundsWithoutResult: { count: 1, abandoned: 1 },
      alerts: ['LEDGER_UNAVAILABLE'],
    };
    const fetch = answerWith(200, answer);
    const shown = { count: 2, cents: 5000 };
    expect(await gateway.readDashboard({ from, to })).toEqual({
      from: answer.from,
      to: answer.to,
      totals: [{ currency: 'EUR', withoutResult: shown, succeeded: shown, failed: shown, refunded: shown }],
      failureRate: undefined,
      payments: none,
      refunds: { count: 1, abandoned: 1 },
      ledger: undefined,
      alerts: ['LEDGER_UNAVAILABLE'],
    });
    expect(Object.fromEntries(askedUrl(fetch).searchParams)).toEqual({ from: answer.from, to: answer.to });
  });
});
