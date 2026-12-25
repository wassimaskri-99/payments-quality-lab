import type { PaymentEvent } from '@payments-api/domain/payment-event/payment-event';
import { ApplicationError } from '@payments-api/application/application-error';
import { ReceiveProviderNotification } from '@payments-api/application/use-cases/receive-provider-notification';
import { ReceiveRefundNotification } from '@payments-api/application/use-cases/receive-refund-notification';
import { ReceiveUnknownRefund } from '@payments-api/application/use-cases/receive-unknown-refund';
import { ReconcileRefunds } from '@payments-api/application/use-cases/reconcile-refunds';
import { SendRefund } from '@payments-api/application/use-cases/send-refund';
import { SettleRefund } from '@payments-api/application/use-cases/settle-refund';
import { settlePayin } from '@payments-api/domain/payin/payin';
import { acknowledgeRefund, type Refund, type RefundResult } from '@payments-api/domain/refund/refund';
import { aContext, aPayin } from '@support/payment-events';
import { aPayer } from '@support/suites/payer-repository.suite';
import { aRefund } from '@support/suites/refund-repository.suite';
import { anAdmin } from '@support/suites/session-storage.suite';
import { context, FakePayinProvider, FakePublisher, FakeRefundProvider, inMemoryStores } from './fakes';

export const START = Date.parse('2026-12-25T10:00:00.000Z');
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const WEBHOOK = context('22222222-2222-4222-8222-222222222222');
export const SUCCEEDED: RefundResult = { status: 'SUCCEEDED' };
export const FAILED: RefundResult = { status: 'FAILED', failureCode: '101101' };

/** What the operator is told. */
function people() {
  const unknown: string[] = [];
  const undecided: (readonly string[])[] = [];
  const paidAfterFailure: string[] = [];
  return {
    ...{ unknown, undecided, paidAfterFailure },
    onUnknownSuccess: ({ resourceId }: PaymentEvent) => void unknown.push(resourceId),
    onUndecided: ({ resourceId }: PaymentEvent, suspects: readonly Refund[]) =>
      void undecided.push([resourceId, ...suspects.map(({ id }) => id)]),
    onSuccessAfterFailure: ({ id }: Refund) => void paidAfterFailure.push(id),
  };
}

/** A pay-in with refunds in the real in-memory storage; Mangopay and Kafka are fakes, and the clock moves by hand. */
export async function setUp() {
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
  const { unknown, undecided, paidAfterFailure, ...told } = people();
  const receive = new ReceiveProviderNotification({
    unitOfWork,
    provider: new FakePayinProvider(),
    clock,
    onUnknownSuccess: () => undefined,
    onSuccessAfterFailure: () => undefined,
    refundNotifications: new ReceiveRefundNotification({
      unitOfWork,
      provider,
      onSuccessAfterFailure: told.onSuccessAfterFailure,
      unknownRefunds: new ReceiveUnknownRefund({ unitOfWork, provider, ...told }),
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
    ...{
      publisher,
      unitOfWork,
      payin,
      provider,
      unknown,
      undecided,
      paidAfterFailure,
      stored,
      read,
      reconciler,
      sendRefund,
      settleRefund,
    },
    advance: (by: number) => void (ms += by),
    pass: () => reconcile.execute(new AbortController().signal),
    notify: (eventType: string, resourceId = 'refund_m_1', unixDate = START / 1000) =>
      receive.execute({ eventType, resourceId, unixDate }, WEBHOOK),
  };
}
export const codeOf = (work: Promise<unknown>) =>
  work.then(
    outcome => outcome,
    (e: unknown) => (e instanceof ApplicationError ? e.code : e),
  );
