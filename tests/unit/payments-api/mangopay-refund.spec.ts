import { expect, test } from '@playwright/test';
import type { ProviderFailure } from '@payments-api/application/ports/payment-provider';
import { CreateRefund } from '@payments-api/application/use-cases/create-refund';
import { ReconcileRefunds } from '@payments-api/application/use-cases/reconcile-refunds';
import { SendRefund } from '@payments-api/application/use-cases/send-refund';
import { SettleRefund } from '@payments-api/application/use-cases/settle-refund';
import { settlePayin } from '@payments-api/domain/payin/payin';
import { Money } from '@payments-api/domain/payin/value-objects';
import { RefundId } from '@payments-api/domain/refund/refund';
import { noopMetrics } from '@payments-api/infrastructure/metrics/noop-metrics';
import { MangopayClient } from '@payments-api/infrastructure/mangopay/mangopay-client';
import { MangopayRefundGateway } from '@payments-api/infrastructure/mangopay/mangopay-refund-gateway';
import { aContext, aPayin } from '@support/payment-events';
import { type ScriptedAnswer, startScriptedMangopay } from '@support/scripted-mangopay';
import { aPayer } from '@support/suites/payer-repository.suite';
import { anAdmin } from '@support/suites/session-storage.suite';
import { context, fixedClock, inMemoryStores, sequentialIds } from './fakes';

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
  const time = { clock: fixedClock(), sleep: () => Promise.resolve(), metrics: noopMetrics };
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

  test('the Tag says which refund of ours it is; the key stays the one of before our id was in the Tag', async () => {
    const [call] = (await ask(says({ Id: 'refund_m_1', Status: 'SUCCEEDED' }))).calls;
    expect(JSON.parse(call!.body)).toEqual({
      AuthorId: 'user_m_1',
      DebitedFunds: { Currency: 'EUR', Amount: 1000 },
      Fees: { Currency: 'EUR', Amount: 0 },
      Tag: 'payments-quality-lab ref_0123456789ab',
    });
    // computed with the code of before PQL-46: another key for a refund asked by that version would give back twice
    expect(call!.idempotencyKey).toBe('c8376cc7-5ba8-65e2-d8cd-866145c313f3');
  });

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

  const find = (body: object, id = 'refund_m_1') =>
    answersOf([says(body)], gateway => gateway.findRefund(id, context()));
  const shown = {
    ...{ providerRefundId: 'refund_m_1', providerPayinId: 'payin_m_1' },
    ...{ amount: { value: 1000, currency: 'EUR' }, result: { status: 'SUCCEEDED' } },
  };

  for (const [Tag, madeFor] of [
    ['payments-quality-lab ref_0123456789ab', { madeFor: 'ref_0123456789ab' }],
    ['payments-quality-lab', { madeFor: 'unnamed' }],
    ['payments-quality-lab ref_0123456789abc', {}],
    ['another-app ref_0123456789ab', {}],
    ['', {}],
    [null, {}],
    [undefined, {}],
  ] as const) {
    test(`a refund we do not know, with the Tag ${JSON.stringify(Tag)}`, async () => {
      const { outcome, calls } = await find({ ...refund, Tag });
      expect(outcome).toEqual({ ...shown, ...madeFor });
      expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['GET /v2.01/c/refunds/refund_m_1']);
    });
  }

  test('a refund we do not know: still running, failed, or unknown to Mangopay too', async () => {
    expect((await find({ ...refund, Status: 'CREATED' })).outcome).toEqual({ ...shown, result: undefined });
    const failed = { status: 'FAILED', failureCode: '101101' };
    const { outcome } = await find({ ...refund, Status: 'FAILED', ResultCode: '101101' });
    expect(outcome).toEqual({ ...shown, result: failed });
    const unknown = await answersOf([{ status: 404 }], gateway => gateway.findRefund('refund_m_1', context()));
    expect(unknown.outcome).toBe('REJECTED 404');
  });

  for (const change of [{ Id: 'refund_m_2' }, { InitialTransactionId: undefined }, { DebitedFunds: undefined }]) {
    test(`a refund we do not know, an answer that proves nothing: another ${Object.keys(change).join()}, or none`, async () => {
      expect((await find({ ...refund, ...change })).outcome).toBe('UNAVAILABLE');
    });
  }

  test('an id chosen by an unknown caller never leads to another address of Mangopay', async () => {
    for (const id of ['.', '..']) expect(await find(refund, id)).toEqual({ outcome: 'REJECTED', calls: [] });
    const { calls } = await find(refund, '../users?x#y');
    expect(calls.map(c => c.path)).toEqual(['/v2.01/c/refunds/..%2Fusers%3Fx%23y']);
  });

  test('already asked (409): the first answer is read, whatever it was', async () => {
    const already = (StatusCode: string, Resource: object) =>
      ask({ status: 409 }, says({ StatusCode, Resource })).then(({ outcome }) => outcome);
    expect(await already('200', { Id: 'refund_m_1', Status: 'CREATED' })).toEqual({ providerRefundId: 'refund_m_1' });
    expect(await already('400', {})).toBe('REJECTED 400');
    expect(await already('500', {})).toBe('UNAVAILABLE 500');
  });
});

test.describe('A refund whose first answer was lost (unit, scripted Mangopay)', () => {
  const START = Date.parse('2026-12-25T10:00:00.000Z');
  const TOKEN: ScriptedAnswer = { body: '{"access_token":"t","expires_in":3600}' };
  /** Mangopay does it, and the connection is cut in its answer. */
  const LOST: ScriptedAnswer = { cutAfterHeaders: true };

  /** A pay-in of 25.00 EUR, paid; two clients of Mangopay, as in the API: that of the requests and that of the pass. */
  async function setUp(script: ScriptedAnswer[], tokens: ScriptedAnswer[]) {
    let ms = START;
    const clock = { now: () => new Date(ms) };
    const { payers, unitOfWork } = inMemoryStores();
    const payer = await payers.save(aPayer());
    const payin = settlePayin(aPayin(payer.id), { status: 'SUCCEEDED' }, clock.now());
    await unitOfWork.run(async ({ payins }) => {
      await payins.create({ ...payin, status: 'CREATED' }, aContext());
      await payins.changeStatus(payin, 'CREATED', aContext());
    });
    const mangopay = await startScriptedMangopay(script, tokens);
    const config = { baseUrl: mangopay.url, clientId: 'c', apiKey: 'k', timeoutMs: 500, maxAttempts: 1 };
    const time = { clock, sleep: () => Promise.resolve(), metrics: noopMetrics };
    const sender = () => {
      const provider = new MangopayRefundGateway(
        new MangopayClient({ ...config, backoffMs: 0, retryAfterMaxMs: 0 }, time),
      );
      return { provider, sendRefund: new SendRefund({ provider, unitOfWork, payers, clock }) };
    };
    const create = new CreateRefund({
      enabled: true,
      ...{ unitOfWork, payers, clock, sendRefund: sender().sendRefund, ids: sequentialIds() },
      onUnknownResult: () => undefined,
    });
    const reconcile = new ReconcileRefunds({
      ...{ unitOfWork, clock, newRequestId: () => context().requestId },
      settleRefund: new SettleRefund({ ...sender(), unitOfWork, clock }),
    });
    const { id: accountId, email } = anAdmin();
    return {
      mangopay,
      refundAll: async (idempotencyKey: string) => {
        const requestedBy = { accountId, email };
        const { refund } = await create.execute(
          { payinId: payin.id, amount: payin.amount, idempotencyKey, requestedBy },
          context(),
        );
        return refund;
      },
      passLater: () => {
        ms += 6 * 60_000;
        return reconcile.execute(new AbortController().signal);
      },
      statusOf: (id: string) =>
        unitOfWork.run(async ({ refunds }) => (await refunds.findById(RefundId.parse(id)))?.status),
    };
  }

  for (const [what, script, tokens] of [
    ['no token (400)', [LOST], [TOKEN, { status: 400 }]],
    ['no token (401)', [LOST], [TOKEN, { status: 401 }]],
    ['no token (404)', [LOST], [TOKEN, { status: 404 }]],
    ['no new token (400) after a 401', [LOST, { status: 401 }], [TOKEN, TOKEN, { status: 400 }]],
    ['the first answer unreadable (404)', [LOST, { status: 409 }, { status: 404 }], [TOKEN]],
    ['the first answer unreadable (400)', [LOST, { status: 409 }, { status: 400 }], [TOKEN]],
  ] satisfies [string, ScriptedAnswer[], ScriptedAnswer[]][]) {
    test(`asked again, ${what}: still CREATED, its amount cannot be given back a second time`, async () => {
      const { mangopay, refundAll, passLater, statusOf } = await setUp(script, tokens);
      const first = await refundAll('key-1-0123456789abcdef');
      const pass = await passLater();
      const status = await statusOf(first.id);
      const second = await refundAll('key-2-0123456789abcdef').catch((error: unknown) => error);
      await mangopay.stop();
      expect(pass).toMatchObject({ settled: 0, unknown: 0, failures: [{ id: first.id }] });
      expect([first.status, status]).toEqual(['CREATED', 'CREATED']);
      expect(second).toMatchObject({ code: 'REFUND_EXCEEDS_PAYIN' });
    });
  }
});
