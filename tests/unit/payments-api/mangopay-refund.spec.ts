import { expect, test } from '@playwright/test';
import type { ProviderFailure } from '@payments-api/application/ports/payment-provider';
import { Money } from '@payments-api/domain/payin/value-objects';
import { RefundId } from '@payments-api/domain/refund/refund';
import { MangopayClient } from '@payments-api/infrastructure/mangopay/mangopay-client';
import { MangopayRefundGateway } from '@payments-api/infrastructure/mangopay/mangopay-refund-gateway';
import { type ScriptedAnswer, startScriptedMangopay } from '@support/scripted-mangopay';
import { context, fixedClock } from './fakes';

const request = {
  refundId: RefundId.parse('ref_0123456789ab'),
  providerPayinId: 'payin_m_1',
  providerUserId: 'user_m_1',
  amount: Money.create(1000, 'EUR'),
};

/** The real adapter in front of a scripted Mangopay; `use` gets the gateway, and gives what happened. */
async function answersOf<T>(script: ScriptedAnswer[], use: (gateway: MangopayRefundGateway) => Promise<T>) {
  const mangopay = await startScriptedMangopay(script);
  const config = { baseUrl: mangopay.url, clientId: 'c', apiKey: 'k', timeoutMs: 500, maxAttempts: 1 };
  const time = { clock: fixedClock(), sleep: () => Promise.resolve() };
  const gateway = new MangopayRefundGateway(new MangopayClient({ ...config, backoffMs: 0, retryAfterMaxMs: 0 }, time));
  const outcome = await use(gateway).catch((e: ProviderFailure) => `${e.kind} ${e.status ?? ''}`.trim());
  await mangopay.stop();
  return { outcome, calls: mangopay.calls };
}
const ask = (...script: ScriptedAnswer[]) => answersOf(script, gateway => gateway.refundPayin(request, context()));
const says = (body: object): ScriptedAnswer => ({ body: JSON.stringify(body) });

test.describe('MangopayRefundGateway (unit, scripted Mangopay)', () => {
  for (const [what, body, expected] of [
    [
      'done',
      { Id: 'refund_m_1', Status: 'SUCCEEDED' },
      { providerRefundId: 'refund_m_1', result: { status: 'SUCCEEDED' } },
    ],
    ['still running', { Id: 'refund_m_1', Status: 'CREATED' }, { providerRefundId: 'refund_m_1' }],
    ['in a status we do not know', { Id: 'refund_m_1', Status: 'NEW' }, { providerRefundId: 'refund_m_1' }],
    [
      'failed',
      { Id: 'refund_m_1', Status: 'FAILED', ResultCode: '101101' },
      { providerRefundId: 'refund_m_1', result: { status: 'FAILED', failureCode: '101101' } },
    ],
    [
      'failed, with a code that is not one',
      { Id: 'refund_m_1', Status: 'FAILED', ResultCode: 'no money' },
      { providerRefundId: 'refund_m_1', result: { status: 'FAILED' } },
    ],
  ] as const) {
    test(`a refund ${what}`, async () => {
      const { outcome, calls } = await ask(says(body));
      expect(outcome).toEqual(expected);
      expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['POST /v2.01/c/payins/payin_m_1/refunds']);
    });
  }

  test('an answer without an id tells nothing: the refund may exist', async () => {
    expect((await ask(says({ Status: 'SUCCEEDED' }))).outcome).toBe('UNAVAILABLE');
    expect((await ask({ body: 'null' })).outcome).toBe('UNAVAILABLE');
  });

  for (const [status, outcome] of [
    [400, 'REJECTED 400'],
    [404, 'REJECTED 404'],
    [403, 'UNAVAILABLE 403'],
    [408, 'UNAVAILABLE 408'],
    [429, 'UNAVAILABLE 429'],
    [500, 'UNAVAILABLE 500'],
  ] as const) {
    test(`Mangopay answers ${status}: ${outcome}`, async () => {
      expect((await ask({ status })).outcome).toBe(outcome);
    });
  }

  test('two refused tokens: the refund is not refused, an earlier try may have made it', async () => {
    const { outcome, calls } = await ask({ status: 401 }, { status: 401 });
    expect([outcome, calls.length]).toEqual(['UNAVAILABLE 401', 2]);
  });

  const query = { providerRefundId: 'refund_m_1', providerPayinId: 'payin_m_1', amount: request.amount };
  const refund = {
    Id: 'refund_m_1',
    Status: 'SUCCEEDED',
    InitialTransactionId: 'payin_m_1',
    DebitedFunds: { Currency: 'EUR', Amount: 1000 },
  };
  const read = (body: object) =>
    answersOf([says(body)], async gateway => (await gateway.readRefund(query, context())) ?? 'running');

  test('a refund is read by its id', async () => {
    const { outcome, calls } = await read(refund);
    expect(outcome).toEqual({ status: 'SUCCEEDED' });
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['GET /v2.01/c/refunds/refund_m_1']);
    expect((await read({ ...refund, Status: 'CREATED' })).outcome).toBe('running');
  });

  for (const change of [
    { Id: 'refund_m_2' },
    { InitialTransactionId: 'payin_m_2' },
    { DebitedFunds: { Currency: 'EUR', Amount: 999 } },
    { DebitedFunds: { Currency: 'USD', Amount: 1000 } },
    { DebitedFunds: undefined },
  ]) {
    test(`an answer about something else proves nothing: ${JSON.stringify(change)}`, async () => {
      expect((await read({ ...refund, ...change })).outcome).toBe('UNAVAILABLE');
    });
  }

  test('already asked (409): the first answer is read, whatever it was', async () => {
    const already = (StatusCode: string, Resource: object) =>
      ask({ status: 409 }, says({ StatusCode, Resource })).then(({ outcome }) => outcome);
    expect(await already('200', { Id: 'refund_m_1', Status: 'CREATED' })).toEqual({ providerRefundId: 'refund_m_1' });
    expect(await already('400', {})).toBe('REJECTED 400');
    expect(await already('500', {})).toBe('UNAVAILABLE 500');
  });
});
