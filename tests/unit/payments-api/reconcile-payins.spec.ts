import { expect, test } from '@playwright/test';
import { ProviderFailure } from '@payments-api/application/ports/payment-provider';
import { ReceiveProviderNotification } from '@payments-api/application/use-cases/receive-provider-notification';
import { ReadDashboard } from '@payments-api/application/use-cases/read-dashboard';
import { ReconcilePayins } from '@payments-api/application/use-cases/reconcile-payins';
import { SettlePayin } from '@payments-api/application/use-cases/settle-payin';
import type { Payin, PayinOutcome } from '@payments-api/domain/payin/payin';
import { readResultEvent } from '@payments-api/domain/payment-event/payment-event';
import { eventSchemaErrors } from '@support/events';
import { toMessage } from '@payments-api/infrastructure/messaging/payment-event.message';
import { aPayin } from '@support/payment-events';
import { aPayer } from '@support/suites/payer-repository.suite';
import {
  context,
  failure,
  FakePublisher,
  fixedClock,
  inMemoryStores,
  noRefundNotifications,
  RecordingMetrics,
} from './fakes';

const NOW = new Date('2026-12-17T15:00:00.000Z');
const PASS = '33333333-3333-4333-8333-333333333333';
const CREATION = context('11111111-1111-4111-8111-111111111111');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SUCCEEDED: PayinOutcome = { status: 'SUCCEEDED' };

/** The real in-memory storage; `answers` = what Mangopay says of each pay-in (nothing = still running). */
async function setUp() {
  const publisher = new FakePublisher();
  const { payers, unitOfWork, figures } = inMemoryStores(publisher);
  const payer = await payers.save(aPayer());
  const answers = new Map<string, PayinOutcome | ProviderFailure>();
  const read: string[] = [];
  const provider = {
    onRead: async (): Promise<unknown> => undefined,
    async readPayinOutcome(id: string): Promise<PayinOutcome | undefined> {
      read.push(id);
      await provider.onRead();
      const answer = answers.get(id);
      if (answer instanceof ProviderFailure) throw answer;
      return answer;
    },
  };
  const clock = fixedClock(NOW.toISOString());
  const metrics = new RecordingMetrics();
  const reconcilerOf = () =>
    new ReconcilePayins({
      unitOfWork,
      settlePayin: new SettlePayin({ unitOfWork, provider, clock }),
      metrics,
      clock,
      newRequestId: () => PASS,
    });
  const reconciler = reconcilerOf();
  const pass = (stop = new AbortController().signal) => reconciler.execute(stop);
  /** Pay-ins stored that many milliseconds ago, one after the other. */
  const stored = async (...ages: number[]): Promise<Payin[]> => {
    const payins = ages.map(age => aPayin(payer.id, new Date(NOW.getTime() - age)));
    for (const payin of payins) await unitOfWork.run(stores => stores.payins.create(payin, CREATION));
    return payins;
  };
  const statusOf = async ({ id }: Payin) => (await unitOfWork.run(({ payins }) => payins.findById(id)))?.status;
  const reconciled = () => metrics.recorded.filter(({ name }) => name === 'payins_reconciled_total').length;
  return {
    reconciled,
    figures,
    unitOfWork,
    provider,
    publisher,
    clock,
    answers,
    read,
    reconcilerOf,
    pass,
    stored,
    statusOf,
  };
}

test.describe('The result of a pay-in, read by an instance whose clock is late (unit)', () => {
  for (const [what, settle] of [
    [
      'a notification',
      ({ unitOfWork, provider, clock }, payin) =>
        new ReceiveProviderNotification({
          ...{ unitOfWork, provider, clock, refundNotifications: noRefundNotifications },
          onUnknownSuccess: () => undefined,
          onSuccessAfterFailure: () => undefined,
        }).execute(
          { eventType: 'PAYIN_NORMAL_SUCCEEDED', resourceId: payin.providerPayinId, unixDate: NOW.getTime() / 1000 },
          CREATION,
        ),
    ],
    ['our own reading', (deps, payin) => new SettlePayin(deps).execute(payin, CREATION)],
  ] satisfies [string, (on: Awaited<ReturnType<typeof setUp>>, payin: Payin) => Promise<unknown>][]) {
    test(`${what}: the pay-in does not end before it started`, async () => {
      const on = await setUp();
      const [payin] = (await on.stored(-MINUTE)) as [Payin]; // by an instance one minute ahead
      on.answers.set(payin.providerPayinId, SUCCEEDED);
      await settle(on, payin);
      const after = await on.unitOfWork.run(({ payins }) => payins.findById(payin.id));
      expect(after).toEqual({ ...payin, status: 'SUCCEEDED', updatedAt: payin.createdAt });
      expect(on.publisher.sent).toHaveLength(1);
    });
  }
});

test.describe('ReconcilePayins use case (unit, in-memory storage)', () => {
  test('a result never notified: status, date and one event, as if it had been', async () => {
    const { unitOfWork, publisher, answers, pass, stored, reconciled } = await setUp();
    const [payin] = (await stored(21 * MINUTE)) as [Payin];
    answers.set(payin.providerPayinId, { status: 'FAILED', failureCode: '101109' });
    expect(await pass()).toEqual({ requestId: PASS, settled: 1, failures: [], unknown: 0, abandoned: 0 });

    const after = await unitOfWork.run(({ payins }) => payins.findById(payin.id));
    expect(after).toEqual({ ...payin, status: 'FAILED', failureCode: '101109', updatedAt: NOW });
    expect(publisher.sent).toMatchObject([
      {
        type: 'PAYIN_NORMAL_FAILED',
        resourceId: payin.providerPayinId,
        occurredAt: NOW,
        payin: { payinId: payin.id, status: 'FAILED', amount: payin.amount },
      },
    ]);
    expect(eventSchemaErrors(JSON.parse(JSON.stringify(toMessage(publisher.sent[0]!))))).toEqual([]);
    expect(publisher.requestIds).toEqual([CREATION.requestId]);
    expect((await pass()).settled).toBe(0);
    expect(publisher.sent).toHaveLength(1);
    expect(reconciled()).toBe(1);
  });

  test('a dead webhook is told: 3 pay-ins in a row settled here; the first one notified again ends the alert', async () => {
    const { unitOfWork, provider, figures, clock, answers, pass, stored } = await setUp();
    const dashboard = new ReadDashboard({ figures, ledger: undefined, clock, onLedgerProblem: () => undefined });
    const alerts = async () => (await dashboard.execute({}, CREATION)).alerts;
    const settle = async (count: number) => {
      const payins = await stored(...Array.from({ length: count }, () => 21 * MINUTE));
      for (const { providerPayinId } of payins) answers.set(providerPayinId, { status: 'SUCCEEDED' });
      await pass();
      return payins;
    };
    await settle(2);
    expect(await alerts()).not.toContain('NOTIFICATIONS_MISSING');
    const [third] = (await settle(1)) as [Payin];
    expect(await alerts()).toContain('NOTIFICATIONS_MISSING');
    const receive = new ReceiveProviderNotification({
      ...{ unitOfWork, provider, clock, refundNotifications: noRefundNotifications },
      onUnknownSuccess: () => undefined,
      onSuccessAfterFailure: () => undefined,
    });
    const notification = { eventType: 'PAYIN_NORMAL_SUCCEEDED', unixDate: NOW.getTime() / 1000 };
    await receive.execute({ ...notification, resourceId: 'payin_of_nobody' }, CREATION);
    expect(await alerts()).toContain('NOTIFICATIONS_MISSING');
    await receive.execute({ ...notification, resourceId: third.providerPayinId }, CREATION);
    expect(await alerts()).not.toContain('NOTIFICATIONS_MISSING');
  });

  test('read from 20 minutes to 7 days after the creation, the oldest first; the older ones are only counted', async () => {
    const { read, pass, stored } = await setUp();
    const [, twenty, , week] = await stored(20 * MINUTE - 1, 20 * MINUTE, 7 * DAY + 1, 7 * DAY, 8 * DAY);
    expect(await pass()).toMatchObject({ settled: 0, failures: [], abandoned: 2 });
    expect(read).toEqual([week!.providerPayinId, twenty!.providerPayinId]);
  });

  test('each pay-in and each result has an event id of its own', async () => {
    const { publisher, answers, pass, stored } = await setUp();
    const [a, b] = (await stored(2 * DAY, DAY)) as [Payin, Payin];
    answers.set(a.providerPayinId, SUCCEEDED);
    answers.set(b.providerPayinId, SUCCEEDED);
    expect((await pass()).settled).toBe(2);
    const { eventId } = readResultEvent({ ...a, status: 'FAILED' });
    expect(new Set([eventId, ...publisher.sent.map(e => e.eventId)]).size).toBe(3);
  });

  test('one failure: told with our id, the next pay-ins are read', async () => {
    const { answers, pass, stored, statusOf } = await setUp();
    const [broken, fine] = (await stored(2 * DAY, DAY)) as [Payin, Payin];
    const down = failure('UNAVAILABLE');
    answers.set(broken.providerPayinId, down);
    answers.set(fine.providerPayinId, SUCCEEDED);
    const { settled, failures } = await pass();
    expect([settled, failures.map(f => f.id)]).toEqual([1, [broken.id]]);
    expect(failures[0]!.error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect([await statusOf(broken), await statusOf(fine)]).toEqual(['CREATED', 'SUCCEEDED']);
  });

  test('a pay-in that Mangopay does not know: told once, counted at every pass, and still read', async () => {
    const { answers, read, pass, stored } = await setUp();
    const [lost, refused] = (await stored(2 * DAY, DAY)) as [Payin, Payin];
    answers.set(lost.providerPayinId, new ProviderFailure('REJECTED', 'not found', 1, 404));
    answers.set(refused.providerPayinId, new ProviderFailure('REJECTED', 'forbidden', 1, 403));
    const told = async () => {
      const { failures, unknown } = await pass();
      return [failures.map(f => f.id), unknown];
    };
    expect(await told()).toEqual([[lost.id, refused.id], 1]);
    expect(await told()).toEqual([[refused.id], 1]);
    expect(read).toHaveLength(4);
    answers.set(lost.providerPayinId, failure('TIMEOUT')); // another problem: told
    expect(await told()).toEqual([[lost.id, refused.id], 0]);
    answers.set(lost.providerPayinId, SUCCEEDED);
    expect((await pass()).settled).toBe(1);
  });

  test('three failures in a row end the pass; the next one goes on after them, then starts again', async () => {
    const { answers, read, pass, stored } = await setUp();
    const payins = await stored(5 * DAY, 4 * DAY, 3 * DAY, 2 * DAY);
    const ids = payins.map(p => p.providerPayinId);
    for (const id of ids.slice(0, 3)) answers.set(id, failure('TIMEOUT'));
    answers.set(ids[3]!, SUCCEEDED);
    expect(await pass()).toMatchObject({ settled: 0, failures: { length: 3 } });
    expect(await pass()).toMatchObject({ settled: 1, failures: { length: 0 } });
    expect(read).toEqual(ids);
    await pass();
    expect(read.slice(4)).toEqual(ids.slice(0, 3));
  });

  test('a success or a refusal between the failures: the pass goes on', async () => {
    const { answers, read, pass, stored } = await setUp();
    const payins = await stored(...[9, 8, 7, 6, 5, 4, 3, 2].map(hours => hours * 60 * MINUTE));
    const kinds = [
      'TIMEOUT',
      'UNAVAILABLE',
      undefined,
      'TIMEOUT',
      'TIMEOUT',
      'REJECTED',
      'TIMEOUT',
      'TIMEOUT',
    ] as const;
    kinds.forEach((kind, i) => kind && answers.set(payins[i]!.providerPayinId, failure(kind)));
    expect((await pass()).failures).toHaveLength(7);
    expect(read).toHaveLength(8);
  });

  test('pay-ins that Mangopay refuses to tell never end the pass', async () => {
    const { answers, pass, stored, statusOf } = await setUp();
    const payins = await stored(5 * DAY, 4 * DAY, 3 * DAY, 2 * DAY, DAY);
    for (const { providerPayinId } of payins) answers.set(providerPayinId, failure('REJECTED'));
    answers.set(payins[4]!.providerPayinId, SUCCEEDED);
    expect(await pass()).toMatchObject({ settled: 1, failures: { length: 4 } });
    expect(await statusOf(payins[4]!)).toBe('SUCCEEDED');
  });

  test('at most 100 reads per pass; the next pass reads the others, then the first ones again', async () => {
    const { read, pass, stored } = await setUp();
    const payins = await stored(...Array.from({ length: 101 }, () => DAY)); // the same moment: ordered by id
    const ids = payins.sort((a, b) => (a.id < b.id ? -1 : 1)).map(p => p.providerPayinId);
    await pass();
    expect(read).toEqual(ids.slice(0, 100));
    await pass();
    expect(read).toEqual(ids);
    await pass();
    expect(read.slice(101)).toEqual(ids.slice(0, 100));
  });

  test('stopped: the pay-in being read is settled, the next one is not read', async () => {
    const { provider, answers, read, pass, stored, statusOf } = await setUp();
    const [first, second] = (await stored(2 * DAY, DAY)) as [Payin, Payin];
    for (const { providerPayinId } of [first, second]) answers.set(providerPayinId, SUCCEEDED);
    const stopping = new AbortController();
    provider.onRead = async () => stopping.abort();
    expect((await pass(stopping.signal)).settled).toBe(1);
    expect([await statusOf(first), await statusOf(second)]).toEqual(['SUCCEEDED', 'CREATED']);
    expect(read).toHaveLength(1);
  });

  test('two instances and a notification at the same moment: one change, one event with the pay-in of the change', async () => {
    const { unitOfWork, provider, clock, publisher, answers, reconcilerOf, stored, statusOf } = await setUp();
    const [payin] = (await stored(DAY)) as [Payin];
    answers.set(payin.providerPayinId, SUCCEEDED);
    const notify = new ReceiveProviderNotification({
      unitOfWork,
      provider,
      clock,
      refundNotifications: noRefundNotifications,
      onUnknownSuccess: () => undefined,
      onSuccessAfterFailure: () => undefined,
    });
    const running = () => new AbortController().signal;
    const [a, b] = await Promise.all([
      reconcilerOf().execute(running()),
      reconcilerOf().execute(running()),
      notify.execute(
        { eventType: 'PAYIN_NORMAL_SUCCEEDED', resourceId: payin.providerPayinId, unixDate: 1_765_980_000 },
        context(),
      ),
    ]);
    const changes = a.settled + b.settled;
    expect(changes).toBeLessThanOrEqual(1);
    expect([...a.failures, ...b.failures]).toEqual([]);
    expect(await statusOf(payin)).toBe('SUCCEEDED');
    // the notification always leaves its own event: the ledger credits a pay-in once
    expect(publisher.sent).toHaveLength(1 + changes);
    expect(publisher.sent.map(e => e.payin?.status)).toEqual(publisher.sent.map(() => 'SUCCEEDED'));
  });

  test('Kafka refuses the event (memory): the status is undone, the next pass does both', async () => {
    const { publisher, answers, pass, stored, statusOf } = await setUp();
    const [payin] = (await stored(DAY)) as [Payin];
    answers.set(payin.providerPayinId, SUCCEEDED);
    publisher.failures = 1;
    expect((await pass()).failures).toHaveLength(1);
    expect(await statusOf(payin)).toBe('CREATED');
    expect((await pass()).settled).toBe(1);
    expect(publisher.sent).toHaveLength(1);
  });
});
