import { expect, test } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import { ProviderFailure } from '@payments-api/application/ports/payment-provider';
import { ReceiveProviderNotification } from '@payments-api/application/use-cases/receive-provider-notification';
import { ReceiveRefundNotification } from '@payments-api/application/use-cases/receive-refund-notification';
import { ReconcileRefunds } from '@payments-api/application/use-cases/reconcile-refunds';
import { SendRefund } from '@payments-api/application/use-cases/send-refund';
import { SettleRefund } from '@payments-api/application/use-cases/settle-refund';
import { settlePayin } from '@payments-api/domain/payin/payin';
import { acknowledgeRefund, type Refund, type RefundResult, refuseRefund } from '@payments-api/domain/refund/refund';
import { toMessage } from '@payments-api/infrastructure/messaging/payment-event.message';
import { eventSchemaErrors } from '@support/events';
import { aContext, aPayin } from '@support/payment-events';
import { aPayer } from '@support/suites/payer-repository.suite';
import { aRefund } from '@support/suites/refund-repository.suite';
import { anAdmin } from '@support/suites/session-storage.suite';
import { context, failure, FakePayinProvider, FakePublisher, FakeRefundProvider, inMemoryStores } from './fakes';

const START = Date.parse('2026-12-25T10:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEBHOOK = context('22222222-2222-4222-8222-222222222222');
const SUCCEEDED: RefundResult = { status: 'SUCCEEDED' };
const FAILED: RefundResult = { status: 'FAILED', failureCode: '101101' };

/** A pay-in with refunds in the real in-memory storage; Mangopay and Kafka are fakes, and the clock moves by hand. */
async function setUp() {
  let ms = START;
  const clock = { now: () => new Date(ms) };
  const publisher = new FakePublisher();
  const { payers, unitOfWork } = inMemoryStores(publisher);
  const payer = await payers.save(aPayer());
  const payin = settlePayin(aPayin(payer.id), { status: 'SUCCEEDED' }, new Date(START));
  await unitOfWork.run(async ({ payins }) => {
    await payins.create({ ...payin, status: 'CREATED' }, aContext());
    await payins.changeStatus(payin, 'CREATED', aContext());
  });
  const provider = new FakeRefundProvider();
  const admin = anAdmin();
  const sendRefund = new SendRefund({ provider, unitOfWork, payers, clock });
  const settleRefund = new SettleRefund({ unitOfWork, provider, sendRefund, clock });
  const reconciler = () =>
    new ReconcileRefunds({
      unitOfWork,
      settleRefund,
      clock,
      newRequestId: () => WEBHOOK.requestId,
    });
  const reconcile = reconciler();
  const unknown: string[] = [];
  const receive = new ReceiveProviderNotification({
    unitOfWork,
    provider: new FakePayinProvider(),
    clock,
    onUnknownSuccess: () => undefined,
    refundNotifications: new ReceiveRefundNotification({
      unitOfWork,
      provider,
      onUnknownSuccess: ({ resourceId }) => void unknown.push(resourceId),
    }),
  });
  /** A refund stored now, CREATED; `providerRefundId`: Mangopay has given it an id. */
  const stored = async (providerRefundId?: string): Promise<Refund> => {
    const refund = aRefund(payin, admin, { createdAt: clock.now() });
    const known = providerRefundId ? acknowledgeRefund(refund, { providerRefundId }, clock.now()) : refund;
    await unitOfWork.run(async ({ refunds }) => {
      await refunds.create(refund);
      if (providerRefundId) await refunds.update(known);
    });
    return known;
  };
  const read = ({ id }: Refund) => unitOfWork.run(async ({ refunds }) => (await refunds.findById(id))!);
  return {
    ...{ publisher, unitOfWork, payin, provider, unknown, stored, read, reconciler, sendRefund, settleRefund },
    advance: (by: number) => void (ms += by),
    pass: () => reconcile.execute(new AbortController().signal),
    notify: (eventType: string, resourceId = 'refund_m_1', unixDate = START / 1000) =>
      receive.execute({ eventType, resourceId, unixDate }, WEBHOOK),
  };
}
interface Late extends Pick<Awaited<ReturnType<typeof setUp>>, 'sendRefund' | 'settleRefund'> {
  readonly notify: (eventType: string) => Promise<unknown>;
  readonly known: Refund;
  readonly lost: Refund;
}
const codeOf = (work: Promise<unknown>) =>
  work.then(
    outcome => outcome,
    (e: unknown) => (e instanceof ApplicationError ? e.code : e),
  );

test.describe('Event of a refund (unit)', () => {
  test('a result read by us: one event with the pay-in, the refund and the id of the admin request', async () => {
    const { publisher, payin, stored, sendRefund, read } = await setUp();
    const refund = await stored();
    await sendRefund.execute(refund, context());
    const [event, ...others] = publisher.sent;
    expect(others).toEqual([]);
    expect(event).toMatchObject({
      type: 'PAYIN_REFUND_SUCCEEDED',
      resourceId: 'refund_m_1',
      occurredAt: new Date(START),
      payin: { payinId: payin.id, status: 'SUCCEEDED', amount: payin.amount },
      refund: { refundId: refund.id, status: 'SUCCEEDED', amount: refund.amount },
    });
    expect(eventSchemaErrors(JSON.parse(JSON.stringify(toMessage(event!))))).toEqual([]);
    expect(publisher.requestIds).toEqual([refund.requestId]);
    expect((await read(refund)).status).toBe('SUCCEEDED');
  });

  test('no event without a result, nor for a refund that Mangopay never took', async () => {
    const { publisher, provider, stored, sendRefund, read } = await setUp();
    provider.result = undefined;
    const [running, refused] = [await stored(), await stored()];
    expect((await sendRefund.execute(running, context())).providerRefundId).toBe('refund_m_1');
    provider.refuseWith = new ProviderFailure('REJECTED', 'refused', 1, 400);
    await sendRefund.execute(refused, context());
    expect((await read(refused)).status).toBe('FAILED');
    expect(publisher.sent).toEqual([]);
  });

  test('Kafka refuses the event (memory): the result is not stored either', async () => {
    const { publisher, stored, sendRefund, read } = await setUp();
    publisher.failures = 1;
    const refund = await stored();
    expect(await codeOf(sendRefund.execute(refund, context()))).toBe('EVENT_BUS_UNAVAILABLE');
    expect(await read(refund)).toEqual(refund);
  });
});

test.describe('Notification about a refund (unit)', () => {
  for (const [type, result] of [
    ['PAYIN_REFUND_SUCCEEDED', SUCCEEDED],
    ['PAYIN_REFUND_FAILED', FAILED],
  ] as const) {
    test(`${type}, confirmed by Mangopay: stored, one event; again: duplicate`, async () => {
      const { publisher, provider, stored, read, notify, advance } = await setUp();
      const refund = await stored('refund_m_1');
      advance(MINUTE);
      provider.result = result;
      expect(await notify(type)).toBe('published');
      expect(await read(refund)).toEqual({ ...refund, ...result, updatedAt: new Date(START + MINUTE) });
      expect(publisher.sent).toMatchObject([{ type, refund: { refundId: refund.id, status: result.status } }]);
      expect(publisher.requestIds).toEqual([refund.requestId]);
      expect(await notify(type)).toBe('duplicate');
      expect(await notify(type, 'refund_m_1', START / 1000 + 1)).toBe('duplicate'); // another one, for the same result
      expect(publisher.sent).toHaveLength(1);
      expect(provider.read).toHaveLength(1);
    });
  }

  for (const [what, result] of [
    ['still running', undefined],
    ['failed', FAILED],
  ] as const) {
    test(`a forged success while Mangopay says ${what}: refused, nothing changes`, async () => {
      const { publisher, provider, stored, read, notify } = await setUp();
      const refund = await stored('refund_m_1');
      provider.result = result;
      await expect(notify('PAYIN_REFUND_SUCCEEDED')).rejects.toMatchObject({
        code: 'PROVIDER_UNAVAILABLE',
        message: 'The provider does not confirm this result yet',
      });
      expect(await read(refund)).toEqual(refund);
      expect(publisher.sent).toEqual([]);
      provider.result = SUCCEEDED;
      expect(await notify('PAYIN_REFUND_SUCCEEDED')).toBe('published');
    });
  }

  for (const [what, end] of [
    ['a notification', ({ notify }) => notify('PAYIN_REFUND_SUCCEEDED')],
    ['the reconciliation', ({ settleRefund, known }) => settleRefund.execute(known, WEBHOOK)],
    ['the answer to the request', ({ sendRefund, lost }) => sendRefund.execute(lost, WEBHOOK)],
  ] satisfies [string, (on: Late) => Promise<unknown>][]) {
    test(`${what}, read by an instance whose clock is late: the refund does not end before it was asked`, async () => {
      const on = await setUp();
      const [known, lost] = [await on.stored('refund_m_known'), await on.stored()];
      on.advance(-MINUTE);
      await end({ ...on, notify: type => on.notify(type, 'refund_m_known'), known, lost });
      const ended = (await Promise.all([on.read(known), on.read(lost)])).filter(({ status }) => status !== 'CREATED');
      expect(ended).toMatchObject([{ status: 'SUCCEEDED', updatedAt: new Date(START) }]);
    });
  }

  test('refused, on an instance whose clock is late: the refund does not end before it was asked', async () => {
    const { provider, stored, sendRefund, read, advance } = await setUp();
    const refund = await stored();
    advance(-MINUTE);
    provider.refuseWith = new ProviderFailure('REJECTED', 'refused', 1, 400);
    await sendRefund.execute(refund, context());
    expect(await read(refund)).toMatchObject({ status: 'FAILED', updatedAt: new Date(START) });
  });

  test('Mangopay unreachable for the confirmation: not accepted', async () => {
    const { provider, stored, notify } = await setUp();
    await stored('refund_m_1');
    provider.refuseWith = failure('TIMEOUT');
    expect(await codeOf(notify('PAYIN_REFUND_SUCCEEDED'))).toBe('PROVIDER_TIMEOUT');
  });

  test('CREATED announces no result: an event with the refund, Mangopay is not asked', async () => {
    const { publisher, provider, stored, notify } = await setUp();
    await stored('refund_m_1');
    expect(await notify('PAYIN_REFUND_CREATED')).toBe('published');
    expect(provider.read).toEqual([]);
    expect(publisher.sent).toMatchObject([{ type: 'PAYIN_REFUND_CREATED', refund: { status: 'CREATED' } }]);
  });

  test('a refund that is not ours, or whose id is not stored yet: accepted without a refund; a success is told', async () => {
    const { publisher, provider, unknown, notify } = await setUp();
    expect(await notify('PAYIN_REFUND_SUCCEEDED', 'refund_m_other')).toBe('published');
    expect(await notify('PAYIN_REFUND_SUCCEEDED', 'refund_m_other')).toBe('duplicate');
    expect(await notify('PAYIN_REFUND_FAILED', 'refund_m_other')).toBe('published');
    expect(publisher.sent[0]).not.toHaveProperty('refund');
    expect(publisher.requestIds[0]).toBe(WEBHOOK.requestId);
    expect(provider.read).toEqual([]);
    expect(unknown).toEqual(['refund_m_other']);
  });

  test('ended by somebody else while Mangopay was read: no second event', async () => {
    const { publisher, provider, unitOfWork, stored, read, notify } = await setUp();
    const refund = await stored('refund_m_1');
    provider.onAsk = async () => {
      const ended = refuseRefund(refund, new Date(START));
      await unitOfWork.run(({ refunds }) => refunds.update(ended));
    };
    expect(await notify('PAYIN_REFUND_SUCCEEDED')).toBe('duplicate');
    expect((await read(refund)).status).toBe('FAILED');
    expect(publisher.sent).toEqual([]);
  });

  test('read as ended by a unit of work that Kafka then undoes (memory): not accepted, so that it comes again', async () => {
    const { publisher, stored, read, notify } = await setUp();
    const refund = await stored('refund_m_1');
    const kafka = publisher.holdNext();
    const first = codeOf(notify('PAYIN_REFUND_SUCCEEDED'));
    await kafka.started;
    const second = codeOf(notify('PAYIN_REFUND_SUCCEEDED'));
    kafka.refuse();
    expect(await Promise.all([first, second])).toEqual(['EVENT_BUS_UNAVAILABLE', 'PROVIDER_UNAVAILABLE']);
    expect((await read(refund)).status).toBe('CREATED');
    expect(await notify('PAYIN_REFUND_SUCCEEDED')).toBe('published');
    expect(publisher.sent).toHaveLength(1);
  });
});

test.describe('ReconcileRefunds use case (unit)', () => {
  test('read or asked again from 5 minutes after the request, not before', async () => {
    const { provider, publisher, stored, read, pass, advance } = await setUp();
    const [known, lost] = [await stored('refund_m_known'), await stored()];
    advance(5 * MINUTE - 1);
    expect(await pass()).toEqual({ requestId: WEBHOOK.requestId, settled: 0, failures: [], unknown: 0, abandoned: 0 });
    advance(1);
    expect((await pass()).settled).toBe(2);
    expect(provider.read).toEqual(['refund_m_known']);
    expect(provider.asked.map(r => r.refundId)).toEqual([lost.id]);
    expect([(await read(known)).status, (await read(lost)).status]).toEqual(['SUCCEEDED', 'SUCCEEDED']);
    expect(publisher.sent).toHaveLength(2);
    expect((await pass()).settled).toBe(0);
  });

  test('the answer was lost: the same request again finds the refund already made, never a second one', async () => {
    const { provider, stored, sendRefund, read, pass, advance } = await setUp();
    const refund = await stored();
    provider.loseAnswerWith = failure('TIMEOUT');
    expect(await codeOf(sendRefund.execute(refund, context()))).toBe('PROVIDER_TIMEOUT');
    provider.loseAnswerWith = undefined;
    advance(HOUR);
    expect((await pass()).settled).toBe(1);
    expect(provider.asked).toHaveLength(2);
    expect(provider.made.size).toBe(1);
    expect(await read(refund)).toMatchObject({ status: 'SUCCEEDED', providerRefundId: 'refund_m_1' });
  });

  test('without an id: asked until 23 hours, never after: Mangopay forgets the key. It stays reserved, and is counted', async () => {
    const { provider, stored, sendRefund, read, pass, advance } = await setUp();
    const refund = await stored();
    provider.refuseWith = failure('UNAVAILABLE');
    advance(23 * HOUR);
    expect(await pass()).toMatchObject({ failures: [{ id: refund.id }], abandoned: 0 });
    expect(provider.asked).toHaveLength(1);
    provider.refuseWith = undefined;
    advance(1);
    expect(await pass()).toMatchObject({ settled: 0, failures: [], abandoned: 1 });
    expect(await sendRefund.execute(refund, context())).toEqual(refund); // nobody can, whatever the caller
    expect(provider.asked).toHaveLength(1);
    expect((await read(refund)).status).toBe('CREATED');
  });

  test('a pass that lasts beyond the 23 hours does not ask the last ones', async () => {
    const { provider, stored, pass, advance } = await setUp();
    await stored();
    await stored();
    provider.onAsk = async () => advance(1);
    advance(23 * HOUR);
    expect(await pass()).toMatchObject({ settled: 1 });
    expect(provider.asked).toHaveLength(1);
  });

  test('with an id: read for 7 days, then only counted', async () => {
    const { provider, stored, pass, advance } = await setUp();
    await stored('refund_m_1');
    provider.result = undefined;
    advance(7 * DAY);
    expect(await pass()).toMatchObject({ settled: 0, failures: [], abandoned: 0 });
    advance(1);
    expect(await pass()).toMatchObject({ abandoned: 1 });
    expect(provider.read).toEqual(['refund_m_1']);
  });

  test('asked again and refused: FAILED, its amount is free; asked again and still running: its id is kept', async () => {
    const { provider, stored, read, pass, advance } = await setUp();
    const refused = await stored();
    provider.refuseWith = new ProviderFailure('REJECTED', 'refused', 1, 400);
    advance(HOUR);
    expect((await pass()).settled).toBe(1);
    expect((await read(refused)).status).toBe('FAILED');
    provider.refuseWith = undefined;
    provider.result = undefined;
    const running = await stored();
    advance(HOUR);
    expect((await pass()).settled).toBe(0);
    expect(await read(running)).toMatchObject({ status: 'CREATED', providerRefundId: 'refund_m_1' });
  });

  test('a refund that Mangopay does not know any more: told once', async () => {
    const { provider, stored, pass, advance } = await setUp();
    const refund = await stored('refund_m_1');
    provider.refuseWith = new ProviderFailure('REJECTED', 'not found', 1, 404);
    advance(HOUR);
    expect(await pass()).toMatchObject({ failures: [{ id: refund.id }], unknown: 1 });
    expect(await pass()).toMatchObject({ failures: [], unknown: 1 });
  });

  test('two instances and a notification at the same moment: one result, one event', async () => {
    const { publisher, stored, read, reconciler, notify, advance } = await setUp();
    const refund = await stored('refund_m_1');
    advance(HOUR);
    const { signal } = new AbortController();
    const [a, b, notified] = await Promise.all([
      reconciler().execute(signal),
      reconciler().execute(signal),
      notify('PAYIN_REFUND_SUCCEEDED'),
    ]);
    expect(a.settled + b.settled + (notified === 'published' ? 1 : 0)).toBe(1);
    expect((await read(refund)).status).toBe('SUCCEEDED');
    expect(publisher.sent).toHaveLength(1);
  });
});
