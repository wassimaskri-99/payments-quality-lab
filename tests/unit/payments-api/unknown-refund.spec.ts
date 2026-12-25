import { expect, test } from '@playwright/test';
import { ProviderFailure } from '@payments-api/application/ports/payment-provider';
import { type Refund, type RefundAtProvider, RefundId } from '@payments-api/domain/refund/refund';
import { toMessage } from '@payments-api/infrastructure/messaging/payment-event.message';
import { eventSchemaErrors } from '@support/events';
import { context, failure } from './fakes';
import { codeOf, DAY, FAILED, HOUR, setUp, START, SUCCEEDED } from './refund-world';

const LATE = 'refund_m_late';
const SUCCESS = 'PAYIN_REFUND_SUCCEEDED';
type Told = Partial<Pick<RefundAtProvider, 'providerPayinId' | 'amount' | 'madeFor'>>;

/** Mangopay made a refund and its id was never stored: the API died, and stayed down for more than 23 hours. */
async function setUpLate(count = 1) {
  const world = await setUp();
  const refunds: Refund[] = [];
  for (let i = 0; i < count; i++) {
    if (i > 0) world.advance(1); // the oldest first
    refunds.push(await world.stored());
  }
  world.advance(DAY);
  /** What Mangopay shows of the refund it notifies. */
  const shows = (told: Told) => {
    const { providerPayinId } = world.payin;
    const { amount } = refunds[0]!;
    world.provider.shown.set(LATE, { providerRefundId: LATE, providerPayinId, amount, ...told });
  };
  return { ...world, shows, refunds, refund: refunds[0]! };
}

test.describe('Notification about a refund whose id we do not know (unit)', () => {
  for (const [type, result] of [
    [SUCCESS, SUCCEEDED],
    ['PAYIN_REFUND_FAILED', FAILED],
  ] as const) {
    test(`${type}, made for our refund: id, result and one event; Mangopay is not asked for a refund`, async () => {
      const { publisher, provider, unknown, undecided, pass, shows, refund, payin, read, notify } = await setUpLate();
      shows({ madeFor: refund.id });
      provider.result = result;
      expect(await notify(type, LATE)).toBe('published');
      const ended = { ...refund, ...result, providerRefundId: LATE, updatedAt: new Date(START + DAY) };
      expect(await read(refund)).toEqual(ended);
      expect(publisher.sent).toMatchObject([
        {
          type,
          resourceId: LATE,
          payin: { payinId: payin.id },
          refund: { refundId: refund.id, status: result.status },
        },
      ]);
      expect(eventSchemaErrors(JSON.parse(JSON.stringify(toMessage(publisher.sent[0]!))))).toEqual([]);
      expect(publisher.requestIds).toEqual([refund.requestId]);
      expect(await pass()).toMatchObject({ settled: 0, abandoned: 0 });
      expect([provider.read, provider.asked, unknown, undecided]).toEqual([[LATE], [], [], []]);
    });
  }

  test('the same notification again, or another one for the same result: duplicate, one event', async () => {
    const { publisher, provider, shows, refund, notify } = await setUpLate();
    shows({ madeFor: refund.id });
    expect(await Promise.all([notify(SUCCESS, LATE), notify(SUCCESS, LATE), notify(SUCCESS, LATE, 1)])).toEqual([
      'published',
      'duplicate',
      'duplicate',
    ]);
    expect(await notify(SUCCESS, LATE)).toBe('duplicate');
    expect(publisher.sent).toHaveLength(1);
    expect(provider.read).toHaveLength(3); // the last one is about a refund that we know
  });

  test('three refunds of the same amount: the Tag says which one, whatever the order', async () => {
    const { shows, refunds, read, notify, undecided } = await setUpLate(3);
    shows({ madeFor: refunds[1]!.id });
    expect(await notify(SUCCESS, LATE)).toBe('published');
    expect(await Promise.all(refunds.map(async refund => (await read(refund)).providerRefundId))).toEqual([
      undefined,
      LATE,
      undefined,
    ]);
    expect(undecided).toEqual([]);
  });

  test('asked before our id was in the Tag: the only refund of this amount without an id', async () => {
    const { shows, refund, read, notify } = await setUpLate();
    shows({ madeFor: 'unnamed' });
    expect(await notify(SUCCESS, LATE)).toBe('published');
    expect(await read(refund)).toMatchObject({ status: 'SUCCEEDED', providerRefundId: LATE });
  });

  test('another refund of this amount, whose id we have, is not taken for it although it has no result either', async () => {
    const { shows, stored, refund, read, notify } = await setUpLate();
    const running = await stored('refund_m_running');
    shows({ madeFor: 'unnamed' });
    expect(await notify(SUCCESS, LATE)).toBe('published');
    expect(await read(refund)).toMatchObject({ status: 'SUCCEEDED', providerRefundId: LATE });
    expect(await read(running)).toEqual(running);
  });

  for (const [what, count, told] of [
    ['several of ours could be it, and the Tag does not say which', 2, { madeFor: 'unnamed' }],
    ['nothing says that we asked for it: maybe made in Mangopay itself', 1, {}],
  ] satisfies [string, number, Told][]) {
    test(`${what}: nothing is guessed, no refund changes, an admin is told once`, async () => {
      const { publisher, shows, refunds, read, notify, unknown, undecided } = await setUpLate(count);
      shows(told);
      expect(await notify(SUCCESS, LATE)).toBe('published');
      expect(await notify(SUCCESS, LATE)).toBe('duplicate');
      expect(await Promise.all(refunds.map(read))).toEqual(refunds);
      expect(publisher.sent).toHaveLength(1);
      expect(publisher.sent[0]).not.toHaveProperty('refund');
      expect([unknown, undecided]).toEqual([[], [[LATE, ...refunds.map(({ id }) => id)]]]);
    });
  }

  test('sent again when only one is left: settled, although it was received before, under another event id', async () => {
    const { publisher, unitOfWork, shows, refunds, read, notify } = await setUpLate(2);
    shows({ madeFor: 'unnamed' });
    await notify(SUCCESS, LATE);
    const other = { ...refunds[0]!, status: 'SUCCEEDED', providerRefundId: 'refund_m_other' } as const;
    await unitOfWork.run(stores => stores.refunds.update(other));
    expect(await notify(SUCCESS, LATE)).toBe('published');
    expect(await read(refunds[1]!)).toMatchObject({ status: 'SUCCEEDED', providerRefundId: LATE });
    // consumers ignore an event id already seen: the first one left without the refund
    expect(new Set(publisher.sent.map(({ eventId }) => eventId)).size).toBe(2);
  });

  test('the Tag names a refund that Mangopay had refused, or with another amount: told, not changed', async () => {
    const { shows, refund, read, notify, undecided, sendRefund, stored, provider } = await setUpLate();
    const refused = await stored();
    provider.refuseWith = new ProviderFailure('REJECTED', 'refused', 1, 400);
    await sendRefund.execute(refused, context());
    provider.refuseWith = undefined;
    shows({ madeFor: refused.id });
    expect(await notify(SUCCESS, LATE)).toBe('published');
    shows({ madeFor: refund.id, amount: { value: 999, currency: 'EUR' } });
    expect(await notify(SUCCESS, LATE, 2)).toBe('published');
    expect([(await read(refused)).status, (await read(refund)).status]).toEqual(['FAILED', 'CREATED']);
    expect(undecided).toEqual([
      [LATE, refused.id],
      [LATE, refund.id],
    ]);
  });

  for (const [what, told] of [
    ['the pay-in is not ours', { providerPayinId: 'payin_m_elsewhere', madeFor: 'unnamed' }],
    ['another amount than our refund', { amount: { value: 999, currency: 'EUR' } }],
    ['another currency', { amount: { value: 1000, currency: 'USD' } }],
    ['made for a refund of another environment', { madeFor: RefundId.parse('ref_elsewhere000') }],
  ] satisfies [string, Told][]) {
    test(`none of ours, ${what}: an event without a refund; a success is told once`, async () => {
      const { publisher, provider, shows, refund, read, notify, unknown, undecided } = await setUpLate();
      shows(told);
      expect(await notify(SUCCESS, LATE)).toBe('published');
      expect(await notify(SUCCESS, LATE)).toBe('duplicate');
      expect(unknown).toEqual([LATE]);
      provider.result = FAILED;
      expect(await notify('PAYIN_REFUND_FAILED', LATE)).toBe('published');
      expect(publisher.sent.map(event => 'refund' in event)).toEqual([false, false]);
      expect(await read(refund)).toEqual(refund);
      expect([unknown, undecided]).toEqual([[LATE], []]);
    });
  }

  for (const [what, set, code] of [
    ['running', { result: undefined }, 'PROVIDER_UNAVAILABLE'],
    ['failed', { result: FAILED }, 'PROVIDER_UNAVAILABLE'],
    ['unknown (404)', { refuseWith: new ProviderFailure('REJECTED', 'not found', 1, 404) }, 'PROVIDER_REJECTED'],
    ['nothing in time', { refuseWith: failure('TIMEOUT') }, 'PROVIDER_TIMEOUT'],
  ] as const) {
    test(`a success announced while Mangopay says ${what}: refused, nothing stored, and it can come again`, async () => {
      const { publisher, provider, shows, refund, read, notify, unknown, undecided } = await setUpLate();
      shows({ madeFor: refund.id });
      Object.assign(provider, set);
      expect(await codeOf(notify(SUCCESS, LATE))).toBe(code);
      expect(await read(refund)).toEqual(refund);
      expect([publisher.sent, unknown, undecided]).toEqual([[], [], []]);
      Object.assign(provider, { result: SUCCEEDED, refuseWith: undefined });
      expect(await notify(SUCCESS, LATE)).toBe('published');
      expect((await read(refund)).status).toBe('SUCCEEDED');
    });
  }

  test('CREATED announces no result: Mangopay is not asked, nothing is told', async () => {
    const { publisher, provider, notify, unknown, undecided } = await setUpLate();
    expect(await notify('PAYIN_REFUND_CREATED', LATE)).toBe('published');
    expect([publisher.sent.length, provider.read, unknown, undecided]).toEqual([1, [], [], []]);
  });

  test('Kafka refuses the event (memory): neither the result nor the receipt is stored, it comes again', async () => {
    const { publisher, shows, refund, read, notify } = await setUpLate();
    shows({ madeFor: refund.id });
    publisher.failures = 1;
    expect(await codeOf(notify(SUCCESS, LATE))).toBe('EVENT_BUS_UNAVAILABLE');
    expect(await read(refund)).toEqual(refund);
    expect(await notify(SUCCESS, LATE)).toBe('published');
    expect(publisher.sent).toHaveLength(1);
  });
});

test.describe('An unknown refund settled while somebody else works on it (unit)', () => {
  test('the answer to the request of the admin arrives while Mangopay is read: one event', async () => {
    const { publisher, provider, shows, refund, sendRefund, read, notify, advance } = await setUpLate();
    advance(-DAY); // the request is still in progress
    shows({ madeFor: refund.id });
    provider.made.set(refund.id, { providerRefundId: LATE, result: SUCCEEDED });
    provider.onAsk = async () => {
      provider.onAsk = undefined;
      await sendRefund.execute(refund, context());
    };
    expect(await notify(SUCCESS, LATE)).toBe('duplicate');
    expect(await read(refund)).toMatchObject({ status: 'SUCCEEDED', providerRefundId: LATE });
    expect(publisher.sent).toHaveLength(1);
  });

  test('that answer has given the id only, no result: the notification settles it', async () => {
    const { publisher, provider, shows, refund, sendRefund, read, notify, advance } = await setUpLate();
    advance(-DAY);
    shows({ madeFor: 'unnamed' });
    provider.made.set(refund.id, { providerRefundId: LATE });
    provider.onAsk = async () => {
      provider.onAsk = undefined;
      await sendRefund.execute(refund, context());
      shows({ madeFor: 'unnamed' });
    };
    expect(await notify(SUCCESS, LATE)).toBe('published');
    expect((await read(refund)).status).toBe('SUCCEEDED');
    expect(publisher.sent).toHaveLength(1);
  });

  test('notified while the reconciliation asks again within the 23 hours: one result, one event, one refund', async () => {
    const { publisher, provider, shows, refund, pass, read, notify, advance } = await setUpLate();
    advance(-DAY + 23 * HOUR);
    shows({ madeFor: refund.id });
    provider.made.set(refund.id, { providerRefundId: LATE, result: SUCCEEDED });
    provider.onAsk = async () => {
      provider.onAsk = undefined;
      expect(await notify(SUCCESS, LATE)).toBe('published');
    };
    expect(await pass()).toMatchObject({ failures: [] });
    expect(await read(refund)).toMatchObject({ status: 'SUCCEEDED', providerRefundId: LATE });
    expect(publisher.sent).toHaveLength(1);
    expect([provider.asked.length, provider.made.size]).toEqual([1, 1]);
  });
});

// Money has left for a refund that we hold as FAILED: its amount can be given back a second time.
test.describe('A refund given back by Mangopay and held here as FAILED (unit)', () => {
  test('asked with the old Tag, then taken for refused: told as maybe ours, never as made in Mangopay', async () => {
    const { stored, sendRefund, provider, payin, notify, read, undecided, unknown } = await setUp();
    const refused = await stored();
    provider.refuseWith = new ProviderFailure('REJECTED', 'refused', 1, 400);
    await sendRefund.execute(refused, context());
    provider.refuseWith = undefined;
    const { providerPayinId } = payin;
    const shown = { providerRefundId: LATE, providerPayinId, amount: refused.amount };
    provider.shown.set(LATE, { ...shown, madeFor: 'unnamed' });
    await notify(SUCCESS, LATE);
    expect({ undecided, unknown }).toEqual({ undecided: [[LATE, refused.id]], unknown: [] });
    expect((await read(refused)).status).toBe('FAILED');
    // another amount, or no Tag of ours: made in Mangopay itself
    provider.shown.set('refund_m_other', {
      ...shown,
      providerRefundId: 'refund_m_other',
      amount: { value: 1, currency: 'EUR' },
      madeFor: 'unnamed',
    });
    provider.shown.set('refund_m_dashboard', { ...shown, providerRefundId: 'refund_m_dashboard' });
    await notify(SUCCESS, 'refund_m_other');
    await notify(SUCCESS, 'refund_m_dashboard');
    expect(undecided).toHaveLength(1);
    expect(unknown).toEqual(['refund_m_other', 'refund_m_dashboard']);
  });

  test('stored as FAILED with its id, then announced as given back: a duplicate, and somebody is told once', async () => {
    const { stored, provider, notify, read, publisher, paidAfterFailure } = await setUp();
    const refund = await stored('refund_m_1');
    provider.result = FAILED;
    expect(await notify('PAYIN_REFUND_FAILED')).toBe('published');
    expect(await notify('PAYIN_REFUND_FAILED', 'refund_m_1', START / 1000 + 1)).toBe('duplicate');
    expect(paidAfterFailure).toEqual([]);
    provider.result = SUCCEEDED;
    expect([await notify(SUCCESS), await notify(SUCCESS)]).toEqual(['duplicate', 'duplicate']);
    expect(paidAfterFailure).toEqual([refund.id]);
    expect((await read(refund)).status).toBe('FAILED');
    expect(publisher.sent).toHaveLength(1);
  });
});
