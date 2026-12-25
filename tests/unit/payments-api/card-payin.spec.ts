import { expect, test } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import { CatchUpPayin } from '@payments-api/application/use-cases/catch-up-payin';
import { CreatePayin, type CreatePayinDeps } from '@payments-api/application/use-cases/create-payin';
import { GetPayin } from '@payments-api/application/use-cases/get-payin';
import { ReceiveProviderNotification } from '@payments-api/application/use-cases/receive-provider-notification';
import { SettlePayin } from '@payments-api/application/use-cases/settle-payin';
import type { CreatePayinCommand } from '@payments-api/application/dto/payin.dto';
import type { RequestContext } from '@payments-api/application/dto/request-context';
import type { Payin } from '@payments-api/domain/payin/payin';
import { PayerId } from '@payments-api/domain/payer/value-objects';
import { ReturnOrigin } from '@payments-api/domain/payin/value-objects';
import { payinResponseCodec } from '@payments-api/infrastructure/idempotency/payin-response.codec';
import type { Actor } from '@payments-api/application/dto/actor';
import { AccountId } from '@payments-api/domain/account/value-objects';
import { aPayer } from '@support/suites/payer-repository.suite';
import {
  FakePayinProvider,
  FakePublisher,
  context,
  failure,
  fixedClock,
  inMemoryIdempotencyFor,
  inMemoryStores,
  interruptedIdempotencyFor,
  noRefundNotifications,
  sequentialIds,
} from './fakes';

const KEY = '6f1c2a54-0d7e-4c1b-9b8e-1f2a3b4c5d6e';
const CREATION = context('11111111-1111-4111-8111-111111111111');
const WEBHOOK = context('22222222-2222-4222-8222-222222222222');

/** The use cases of a card payment on the real in-memory storage; only Mangopay and Kafka are fakes. */
type Changes = Partial<Pick<CreatePayinDeps, 'returnOrigins' | 'idempotency'>>;
async function setUp(changes: Changes = {}) {
  const provider = new FakePayinProvider();
  const publisher = new FakePublisher();
  const { payers, unitOfWork } = inMemoryStores(publisher);
  const payer = await payers.save(aPayer());
  const idempotency = inMemoryIdempotencyFor<Payin>(payinResponseCodec);
  const settlePayin = new SettlePayin({ unitOfWork, provider, clock: fixedClock('2026-12-17T15:00:00.500Z') });
  const notCaughtUp: unknown[] = [];
  const onFailure = (payin: Payin, error: unknown) => void notCaughtUp.push([payin.id, (error as Error).message]);
  const catchUpPayin = new CatchUpPayin({ unitOfWork, settlePayin, onFailure });
  const deps = {
    catchUpPayin,
    provider,
    payers,
    unitOfWork,
    idempotency,
    clock: fixedClock(),
    ids: sequentialIds(),
    returnOrigins: undefined,
    ...changes,
  };
  const owner: Actor = { accountId: AccountId.parse('acc_0123456789ab'), role: 'user', payerId: payer.id };
  const [creation, reading] = [new CreatePayin(deps), new GetPayin(unitOfWork)];
  /** As the payer of this pay-in, unless told otherwise. */
  const createPayin = {
    execute: (cmd: CreatePayinCommand, ctx: RequestContext, actor: Actor = owner) => creation.execute(cmd, actor, ctx),
  };
  const getPayin = { execute: (id: string, actor: Actor = owner) => reading.execute(id, actor) };
  const paidAfterFailure: string[] = [];
  const receive = new ReceiveProviderNotification({
    unitOfWork,
    provider,
    clock: fixedClock('2026-12-17T15:01:00.000Z'),
    onUnknownSuccess: () => undefined,
    onSuccessAfterFailure: (payin, { requestId }) => void paidAfterFailure.push(`${payin.id} ${requestId}`),
    refundNotifications: noRefundNotifications,
  });
  const command = {
    payerId: payer.id as string,
    amount: { value: 2500, currency: 'EUR' },
    returnUrl: 'http://localhost:5173/paiements/retour',
    idempotencyKey: KEY as string | undefined,
  };
  const pay = async () => (await createPayin.execute(command, CREATION)).payin;
  const notify = (eventType: string, resourceId = 'payin_m_1', unixDate = 1_765_980_000) =>
    receive.execute({ eventType, resourceId, unixDate }, WEBHOOK);
  return { provider, publisher, payer, notCaughtUp, paidAfterFailure, createPayin, getPayin, command, pay, notify };
}

const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (e: unknown) => (e instanceof ApplicationError ? e.code : (e as { rule?: string }).rule),
  );

test.describe('CreatePayin / GetPayin use cases (unit, fake provider)', () => {
  test('starts the payment of the payer at Mangopay and gives the page to go to', async () => {
    const { provider, payer, getPayin, command, pay } = await setUp();
    const payin = await pay();
    expect(payin).toEqual({
      id: 'pay_000000000001',
      payerId: payer.id,
      amount: command.amount,
      status: 'CREATED',
      redirectUrl: 'https://pay.example.com/payin_m_1',
      returnUrl: command.returnUrl,
      providerPayinId: 'payin_m_1',
      createdAt: '2026-12-17T15:00:00.000Z',
      updatedAt: '2026-12-17T15:00:00.000Z',
    });
    const { amount, returnUrl } = command;
    const request = { providerUserId: payer.providerUserId, amount, returnUrl };
    expect(provider.created).toEqual([{ request, key: KEY, requestId: CREATION.requestId }]);
    expect(await getPayin.execute(payin.id)).toEqual(payin);
  });

  test('same key and same payment: replayed, Mangopay is asked once', async () => {
    const { provider, createPayin, command } = await setUp();
    const first = await createPayin.execute(command, CREATION);
    expect(await createPayin.execute(command, CREATION)).toEqual({ payin: first.payin, replayed: true });
    expect(first.replayed).toBe(false);
    expect(provider.created).toHaveLength(1);
  });

  for (const [what, change] of [
    ['amount', { amount: { value: 2501, currency: 'EUR' } }],
    ['currency', { amount: { value: 2500, currency: 'USD' } }],
    ['return address', { returnUrl: 'http://localhost:5173/other' }],
  ] as const) {
    test(`same key, other ${what}: IDEMPOTENCY_KEY_REUSED`, async () => {
      const { createPayin, command, pay } = await setUp();
      await pay();
      expect(await codeOf(createPayin.execute({ ...command, ...change }, CREATION))).toBe('IDEMPOTENCY_KEY_REUSED');
    });
  }

  for (const [what, change, code] of [
    ['no key', { idempotencyKey: undefined }, 'IDEMPOTENCY_KEY_REQUIRED'],
    ['a payer nobody knows', { payerId: 'usr_000000000000' }, 'PAYER_NOT_FOUND'],
    ['a malformed payer id', { payerId: 'x' }, 'payer-id-format'],
    ['an amount of 0', { amount: { value: 0, currency: 'EUR' } }, 'money-amount'],
    ['a currency we do not take', { amount: { value: 1, currency: 'TND' } }, 'money-currency'],
    ['a return address that is a script', { returnUrl: 'javascript:alert(1)' }, 'return-url'],
    ['a return address that is not one', { returnUrl: 'nowhere' }, 'return-url'],
    ['a return address of 221 characters', { returnUrl: `https://a.co/${'x'.repeat(208)}` }, 'return-url'],
  ] as const) {
    test(`${what}: ${code}, Mangopay is not asked`, async () => {
      const { provider, createPayin, command } = await setUp();
      expect(await codeOf(createPayin.execute({ ...command, ...change }, CREATION))).toBe(code);
      expect(provider.created).toEqual([]);
    });
  }

  test('a return address of 220 characters is accepted', async () => {
    const { createPayin, command } = await setUp();
    const returnUrl = `https://a.co/${'x'.repeat(207)}`;
    expect((await createPayin.execute({ ...command, returnUrl }, CREATION)).payin.returnUrl).toBe(returnUrl);
  });

  test('return address on another origin: refused, Mangopay is not asked, and the key stays free', async () => {
    const { provider, createPayin, command } = await setUp({
      returnOrigins: [ReturnOrigin.parse('http://localhost:5173')],
    });
    const elsewhere = { ...command, returnUrl: 'http://localhost:5173@evil.com/' };
    expect(await codeOf(createPayin.execute(elsewhere, CREATION))).toBe('return-url-origin');
    expect(provider.created).toEqual([]);
    expect((await createPayin.execute(command, CREATION)).payin.returnUrl).toBe(command.returnUrl);
  });

  test('Mangopay down: the error is told, nothing is stored, and the same key works later', async () => {
    const { provider, getPayin, pay } = await setUp();
    provider.failWith = failure('UNAVAILABLE');
    expect(await codeOf(pay())).toBe('PROVIDER_UNAVAILABLE');
    expect(await codeOf(getPayin.execute('pay_000000000001'))).toBe('NOT_FOUND');
    provider.failWith = undefined;
    expect((await pay()).status).toBe('CREATED');
  });

  for (const id of ['pay_000000000000', 'nope']) {
    test(`GetPayin "${id}": NOT_FOUND, the id is not repeated`, async () => {
      const { getPayin } = await setUp();
      await expect(getPayin.execute(id)).rejects.toMatchObject({
        code: 'NOT_FOUND',
        message: 'Pay-in not found',
      });
    });
  }
});

const ADMIN: Actor = { accountId: AccountId.parse('acc_00000000000a'), role: 'admin' };
const OTHER: Actor = {
  accountId: AccountId.parse('acc_00000000000b'),
  role: 'user',
  payerId: PayerId.parse('usr_00000000000b'),
};

test.describe('Who can pay for whom, and read what (unit)', () => {
  for (const [who, actor] of [
    ['another user', OTHER],
    ['an admin', ADMIN],
  ] as const) {
    test(`${who} pays for this payer: PAYER_NOT_FOUND like for nobody, also with the key and body of its payment`, async () => {
      const { provider, createPayin, command, pay } = await setUp();
      await pay();
      const refused = createPayin.execute(command, CREATION, actor);
      await expect(refused).rejects.toMatchObject({ code: 'PAYER_NOT_FOUND', message: `No payer ${command.payerId}` });
      const nobody = { ...command, payerId: 'usr_000000000000' };
      await expect(createPayin.execute(nobody, CREATION, actor)).rejects.toMatchObject({
        code: 'PAYER_NOT_FOUND',
        message: 'No payer usr_000000000000',
      });
      expect(provider.created).toHaveLength(1);
    });
  }

  test('the session of a payer that is not stored: PAYER_NOT_FOUND, Mangopay is not asked', async () => {
    const { provider, createPayin, command } = await setUp();
    const theirs = { ...command, payerId: 'usr_00000000000b' };
    expect(await codeOf(createPayin.execute(theirs, CREATION, OTHER))).toBe('PAYER_NOT_FOUND');
    expect(provider.created).toEqual([]);
  });

  test('a pay-in is read by its payer and by an admin; for another user it does not exist', async () => {
    const { getPayin, pay } = await setUp();
    const payin = await pay();
    expect(await getPayin.execute(payin.id)).toEqual(payin);
    expect(await getPayin.execute(payin.id, ADMIN)).toEqual(payin);
    await expect(getPayin.execute(payin.id, OTHER)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Pay-in not found',
    });
  });
});

test.describe('Result of a pay-in, told by a notification (unit)', () => {
  test('SUCCEEDED, confirmed by Mangopay: status, date, and an event with our amount and the creation request id', async () => {
    const { provider, publisher, getPayin, pay, notify } = await setUp();
    const payin = await pay();
    provider.outcome = { status: 'SUCCEEDED' };
    expect(await notify('PAYIN_NORMAL_SUCCEEDED')).toBe('published');
    expect(provider.read).toEqual(['payin_m_1']);
    const updatedAt = '2026-12-17T15:01:00.000Z';
    expect(await getPayin.execute(payin.id)).toEqual({ ...payin, status: 'SUCCEEDED', updatedAt });
    expect(publisher.sent).toMatchObject([
      { type: 'PAYIN_NORMAL_SUCCEEDED', payin: { payinId: payin.id, status: 'SUCCEEDED', amount: payin.amount } },
    ]);
    expect(publisher.requestIds).toEqual([CREATION.requestId]);
  });

  test('FAILED, confirmed by Mangopay: the reason is kept', async () => {
    const { provider, publisher, getPayin, pay, notify } = await setUp();
    const { id } = await pay();
    provider.outcome = { status: 'FAILED', failureCode: '101101' };
    expect(await notify('PAYIN_NORMAL_FAILED')).toBe('published');
    expect(await getPayin.execute(id)).toMatchObject({ status: 'FAILED', failureCode: '101101' });
    expect(publisher.sent[0]?.payin?.status).toBe('FAILED');
  });

  for (const [what, outcome] of [
    ['still running', undefined],
    ['failed', { status: 'FAILED' }],
  ] as const) {
    test(`a forged SUCCEEDED while Mangopay says ${what}: refused, nothing changes, the true one is accepted later`, async () => {
      const { provider, publisher, getPayin, pay, notify } = await setUp();
      const { id } = await pay();
      provider.outcome = outcome;
      await expect(notify('PAYIN_NORMAL_SUCCEEDED')).rejects.toMatchObject({
        code: 'PROVIDER_UNAVAILABLE',
        message: 'The provider does not confirm this result yet',
      });
      expect((await getPayin.execute(id)).status).toBe('CREATED');
      expect(publisher.sent).toEqual([]);
      provider.outcome = { status: 'SUCCEEDED' };
      expect(await notify('PAYIN_NORMAL_SUCCEEDED')).toBe('published');
    });
  }

  test('Mangopay unreachable for the confirmation: not accepted, so that it is sent again', async () => {
    const { provider, publisher, pay, notify } = await setUp();
    await pay();
    provider.failWith = failure('TIMEOUT');
    expect(await codeOf(notify('PAYIN_NORMAL_SUCCEEDED'))).toBe('PROVIDER_TIMEOUT');
    expect(publisher.sent).toEqual([]);
  });

  test('Kafka down: the status is not changed either, and the retry does both', async () => {
    const { provider, publisher, getPayin, pay, notify } = await setUp();
    const { id } = await pay();
    provider.outcome = { status: 'SUCCEEDED' };
    publisher.failures = 1;
    expect(await codeOf(notify('PAYIN_NORMAL_SUCCEEDED'))).toBe('EVENT_BUS_UNAVAILABLE');
    expect((await getPayin.execute(id)).status).toBe('CREATED');
    expect(await notify('PAYIN_NORMAL_SUCCEEDED')).toBe('published');
    expect((await getPayin.execute(id)).status).toBe('SUCCEEDED');
  });

  test('the same notification 3 times at once: one event; a later one of a settled pay-in asks Mangopay nothing', async () => {
    const { provider, publisher, pay, notify } = await setUp();
    await pay();
    provider.outcome = { status: 'SUCCEEDED' };
    const outcomes = await Promise.all([1, 2, 3].map(() => notify('PAYIN_NORMAL_SUCCEEDED')));
    expect(outcomes.sort()).toEqual(['duplicate', 'duplicate', 'published']);
    const asked = provider.read.length;
    expect(await notify('PAYIN_NORMAL_SUCCEEDED', 'payin_m_1', 1_765_980_003)).toBe('published');
    expect(provider.read).toHaveLength(asked);
    expect(publisher.sent.map(e => e.payin?.status)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
  });

  test('the same notification while the first one waits for Kafka, which refuses it: neither is accepted, the credit is not lost', async () => {
    const { provider, publisher, getPayin, pay, notify } = await setUp();
    const { id } = await pay();
    provider.outcome = { status: 'SUCCEEDED' };
    const kafka = publisher.holdNext();
    const first = codeOf(notify('PAYIN_NORMAL_SUCCEEDED'));
    await kafka.started;
    const second = codeOf(notify('PAYIN_NORMAL_SUCCEEDED')); // reads a SUCCEEDED that is undone later
    kafka.refuse();
    expect(await Promise.all([first, second])).toEqual(['EVENT_BUS_UNAVAILABLE', 'PROVIDER_UNAVAILABLE']);
    expect(provider.read).toHaveLength(1); // the second one did take that SUCCEEDED for the truth
    expect(publisher.sent).toEqual([]);
    expect((await getPayin.execute(id)).status).toBe('CREATED');

    expect(await notify('PAYIN_NORMAL_SUCCEEDED')).toBe('published');
    expect(publisher.sent.map(e => e.payin?.status)).toEqual(['SUCCEEDED']);
    expect((await getPayin.execute(id)).status).toBe('SUCCEEDED');
  });

  test('two different results at once: the first one stored wins, and only its event leaves', async () => {
    const { provider, publisher, getPayin, pay, notify } = await setUp();
    const { id } = await pay();
    const answers = [{ status: 'SUCCEEDED' }, { status: 'FAILED', failureCode: '101101' }] as const;
    let asked = 0;
    provider.readPayinOutcome = () => Promise.resolve(answers[asked++]);
    const outcomes = await Promise.all([notify('PAYIN_NORMAL_SUCCEEDED'), notify('PAYIN_NORMAL_FAILED')]);
    expect(outcomes).toEqual(['published', 'duplicate']);
    expect(asked).toBe(2); // both were confirmed before one was stored
    const payin = await getPayin.execute(id);
    expect(payin.status).toBe('SUCCEEDED');
    expect(payin).not.toHaveProperty('failureCode');
    expect(publisher.sent.map(e => [e.type, e.payin?.status])).toEqual([['PAYIN_NORMAL_SUCCEEDED', 'SUCCEEDED']]);
  });

  for (const [first, second] of [
    ['SUCCEEDED', 'FAILED'],
    ['FAILED', 'SUCCEEDED'],
  ] as const) {
    test(`${second} notified for a pay-in already ${first}: a duplicate, no event, Mangopay is not asked`, async () => {
      const { provider, publisher, paidAfterFailure, getPayin, pay, notify } = await setUp();
      const { id } = await pay();
      provider.outcome = { status: first };
      await notify(`PAYIN_NORMAL_${first}`);
      const before = await getPayin.execute(id);
      for (const seconds of [1, 1, 2]) {
        expect(await notify(`PAYIN_NORMAL_${second}`, 'payin_m_1', 1_765_980_000 + seconds)).toBe('duplicate');
      }
      expect(await getPayin.execute(id)).toEqual(before);
      expect(publisher.sent.map(e => e.type)).toEqual([`PAYIN_NORMAL_${first}`]);
      expect(provider.read).toHaveLength(1);
      // the payer may have paid: told once for each notification, and never for the opposite, where the money is counted
      const told = `${id} ${WEBHOOK.requestId}`;
      expect(paidAfterFailure).toEqual(second === 'SUCCEEDED' ? [told, told] : []);
    });
  }

  test('a notification that announces no result, after the result: its event still leaves', async () => {
    const { provider, publisher, pay, notify } = await setUp();
    await pay();
    provider.outcome = { status: 'SUCCEEDED' };
    await notify('PAYIN_NORMAL_SUCCEEDED');
    expect(await notify('PAYIN_NORMAL_CREATED')).toBe('published');
    expect(publisher.sent.map(e => e.payin?.status)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
  });

  test('two notifications of the same result at once: one change of status, both events tell it', async () => {
    const { provider, publisher, getPayin, pay, notify } = await setUp();
    const { id } = await pay();
    provider.outcome = { status: 'SUCCEEDED' };
    await Promise.all([1, 2].map(n => notify('PAYIN_NORMAL_SUCCEEDED', 'payin_m_1', 1_765_980_000 + n)));
    expect((await getPayin.execute(id)).status).toBe('SUCCEEDED');
    expect(publisher.sent.map(e => e.payin?.status)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
  });

  test('CREATED announces no result: an event with the pay-in, Mangopay is not asked', async () => {
    const { provider, publisher, pay, notify } = await setUp();
    await pay();
    expect(await notify('PAYIN_NORMAL_CREATED')).toBe('published');
    expect(provider.read).toEqual([]);
    expect(publisher.sent[0]?.payin?.status).toBe('CREATED');
  });

  test('a pay-in that is not ours: the event leaves without a payin, with the id of the call', async () => {
    const { provider, publisher, notify } = await setUp();
    expect(await notify('PAYIN_NORMAL_SUCCEEDED', 'payin_m_other')).toBe('published');
    expect(provider.read).toEqual([]);
    expect(publisher.sent[0]).not.toHaveProperty('payin');
    expect(publisher.requestIds).toEqual([WEBHOOK.requestId]);
  });
});

test.describe('Result notified before the pay-in is stored: its creation answer was late (unit)', () => {
  for (const outcome of [{ status: 'SUCCEEDED' }, { status: 'FAILED', failureCode: '101109' }] as const) {
    test(`${outcome.status}: read at Mangopay when the pay-in is stored, one more event, this one with the pay-in`, async () => {
      const { provider, publisher, getPayin, pay, notify } = await setUp();
      const type = `PAYIN_NORMAL_${outcome.status}`;
      provider.outcome = outcome;
      expect(await notify(type)).toBe('published'); // unknown here: accepted, never sent again

      const created = await pay();
      expect(created.status).toBe('CREATED'); // the answer of a creation does not change
      expect(await getPayin.execute(created.id)).toMatchObject(outcome);
      expect(provider.read).toEqual(['payin_m_1']);
      expect(publisher.sent.map(e => [e.type, e.payin?.status])).toEqual([
        [type, undefined],
        [type, outcome.status],
      ]);
      expect(new Set(publisher.sent.map(e => e.eventId)).size).toBe(2); // or the ledger would drop the second one
      expect(publisher.requestIds[1]).toBe(CREATION.requestId);
    });
  }

  test('a result notified by somebody else (forged): Mangopay says it still runs, nothing changes', async () => {
    const { publisher, getPayin, pay, notify, notCaughtUp } = await setUp();
    await notify('PAYIN_NORMAL_SUCCEEDED');
    const { id } = await pay();
    expect((await getPayin.execute(id)).status).toBe('CREATED');
    expect(publisher.sent).toHaveLength(1);
    expect(notCaughtUp).toEqual([]);
  });

  test('no result notified before, or that of another pay-in: Mangopay is not asked', async () => {
    const { provider, pay, notify } = await setUp();
    await notify('PAYIN_NORMAL_CREATED');
    await notify('PAYIN_NORMAL_SUCCEEDED', 'payin_m_2');
    await pay();
    expect(provider.read).toEqual([]);
  });

  test('Mangopay does not answer: the creation succeeds all the same, and the failure is told', async () => {
    const { provider, getPayin, pay, notify, notCaughtUp } = await setUp();
    await notify('PAYIN_NORMAL_SUCCEEDED');
    provider.readPayinOutcome = () => Promise.reject(failure('TIMEOUT'));
    const { id } = await pay();
    expect((await getPayin.execute(id)).status).toBe('CREATED');
    expect(notCaughtUp).toEqual([[id, 'provider TIMEOUT']]);
  });

  test('killed once the pay-in is stored, before the answer: the same key gives this pay-in, not a second one', async () => {
    const { store, endLease } = interruptedIdempotencyFor<Payin>(payinResponseCodec);
    const { provider, payer, createPayin, getPayin, command, pay } = await setUp({ idempotency: store });
    // Mangopay gives the same pay-in to the same key (mangopay-client.ts, docs/adr/0012)
    const answers = new Map<string, ReturnType<typeof provider.createCardPayin>>();
    const create = provider.createCardPayin.bind(provider);
    provider.createCardPayin = (request, key, ctx) => {
      const answer = answers.get(key) ?? create(request, key, ctx);
      answers.set(key, answer);
      return answer;
    };
    await expect(pay()).rejects.toThrow('process killed');
    expect(await codeOf(pay())).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
    endLease();
    const { payin, replayed } = await createPayin.execute(command, CREATION);
    expect(replayed).toBe(false);
    expect(payin).toMatchObject({ id: 'pay_000000000001', payerId: payer.id, providerPayinId: 'payin_m_1' });
    expect(await getPayin.execute(payin.id)).toEqual(payin);
    expect(await codeOf(getPayin.execute('pay_000000000002'))).toBe('NOT_FOUND');
    expect((await createPayin.execute(command, CREATION)).replayed).toBe(true);
  });

  test('killed once the pay-in is stored, its result notified since: the same key gives it, Mangopay is not asked again', async () => {
    const { store, endLease } = interruptedIdempotencyFor<Payin>(payinResponseCodec);
    const { provider, publisher, createPayin, command, pay, notify, notCaughtUp } = await setUp({ idempotency: store });
    // Mangopay gives the same pay-in to the same key (docs/adr/0012)
    provider.createCardPayin = () =>
      Promise.resolve({ providerPayinId: 'payin_m_1', redirectUrl: 'https://pay.example.com/payin_m_1' });
    await expect(pay()).rejects.toThrow('process killed');
    provider.outcome = { status: 'SUCCEEDED' };
    expect(await notify('PAYIN_NORMAL_SUCCEEDED')).toBe('published');
    endLease();

    const { payin, replayed } = await createPayin.execute(command, CREATION);
    expect(replayed).toBe(false);
    expect(payin).toMatchObject({ id: 'pay_000000000001', status: 'SUCCEEDED' });
    expect(provider.read).toHaveLength(1); // by the notification
    expect(notCaughtUp).toEqual([]); // nothing is missing: no "next try later" in the logs
    expect(publisher.sent).toHaveLength(1);
  });

  test('a replayed creation asks Mangopay nothing more', async () => {
    const { provider, createPayin, command, pay, notify } = await setUp();
    await notify('PAYIN_NORMAL_SUCCEEDED');
    await pay();
    await createPayin.execute(command, CREATION);
    expect(provider.read).toHaveLength(1);
  });
});
