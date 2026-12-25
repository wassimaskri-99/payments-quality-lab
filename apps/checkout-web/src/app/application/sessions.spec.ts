import type { Status } from '../domain/payment';
import { FakeAttempts, FakeGateway, FakeIntentions, FakeOwner } from './fake-gateway';
import { ListMyPayments, ReadReceipt } from './my-payments';
import { PaymentsFailure } from './payments-gateway';
import { ReadSession, SignIn, SignOut } from './sessions';
import { TabMemory } from './tab-memory';

const password = 'a sentence is easier';
const alex = { firstName: 'Alex', lastName: 'Smith', email: 'alex@example.com', password };
const zoe = { ...alex, firstName: 'Zoé', email: 'zoe@example.com' };
const attempt = { payerId: 'usr_000000000001', amountInCents: 2500, key: 'a-key' };
const intention = { paymentId: 'pay_1', amountInCents: 1000, key: 'b-key' };

async function setUp() {
  const gateway = new FakeGateway();
  await gateway.createAccount(alex, 'key-of-alex');
  await gateway.createAccount(zoe, 'key-of-zoe');
  const attempts = new FakeAttempts();
  const intentions = new FakeIntentions();
  const memory = new TabMemory(new FakeOwner(), attempts, intentions);
  const remember = () => {
    attempts.write([attempt]);
    intentions.write([intention]);
  };
  const remembered = () => [...attempts.read(), ...intentions.read()];
  const useCases = {
    signIn: new SignIn(gateway, memory),
    readSession: new ReadSession(gateway, memory),
    signOut: new SignOut(gateway, memory),
  };
  return { gateway, remember, remembered, ...useCases };
}

describe('SignIn', () => {
  it('opens a session, whatever the spaces around the e-mail', async () => {
    const { signIn } = await setUp();
    const session = { role: 'user', email: alex.email, payerId: 'usr_000000000001' };
    expect(await signIn.execute({ email: ' alex@example.com ', password })).toMatchObject({ value: session });
  });

  it('says when the e-mail or the password is wrong', async () => {
    const { signIn } = await setUp();
    const wrong = { kind: 'failed', failure: { kind: 'wrongCredentials' } };
    expect(await signIn.execute({ ...alex, password: 'wrong' })).toMatchObject(wrong);
  });

  it('the same person again: what has no answer yet is kept, nobody pays twice', async () => {
    const { signIn, remember, remembered } = await setUp();
    await signIn.execute(alex);
    remember();
    await signIn.execute(alex);
    expect(remembered()).toEqual([attempt, intention]);
  });

  it('somebody else on the same computer: nothing of the first person is left', async () => {
    const { signIn, remember, remembered } = await setUp();
    await signIn.execute(alex);
    remember();
    await signIn.execute(zoe);
    expect(remembered()).toEqual([]);
  });
});

describe('ReadSession', () => {
  it('gives nobody, then who is signed in', async () => {
    const { signIn, readSession } = await setUp();
    expect(await readSession.execute()).toEqual({ kind: 'done', value: undefined });
    await signIn.execute(alex);
    expect(await readSession.execute()).toMatchObject({ value: { email: alex.email } });
  });

  it('somebody else has signed in from another tab: the memory of this one is emptied', async () => {
    const { gateway, signIn, readSession, remember, remembered } = await setUp();
    await signIn.execute(alex);
    remember();
    await readSession.execute();
    expect(remembered()).toHaveLength(2);
    await gateway.signIn(zoe);
    await readSession.execute();
    expect(remembered()).toEqual([]);
  });

  it('a session that ended by itself forgets nothing', async () => {
    const { gateway, signIn, readSession, remember, remembered } = await setUp();
    await signIn.execute(alex);
    remember();
    await gateway.signOut();
    await readSession.execute();
    expect(remembered()).toHaveLength(2);
  });
});

describe('SignOut', () => {
  it('ends the session and forgets everything', async () => {
    const { signIn, signOut, readSession, remember, remembered } = await setUp();
    await signIn.execute(alex);
    remember();
    expect(await signOut.execute()).toMatchObject({ kind: 'done' });
    expect(await readSession.execute()).toEqual({ kind: 'done', value: undefined });
    expect(remembered()).toEqual([]);
  });

  it('refused or lost: the person is told, and is still signed in', async () => {
    const { gateway, signIn, signOut, readSession, remember, remembered } = await setUp();
    await signIn.execute(alex);
    remember();
    gateway.failNext(new PaymentsFailure('unreachable'));
    expect(await signOut.execute()).toMatchObject({ kind: 'failed' });
    expect(await readSession.execute()).toMatchObject({ value: { email: alex.email } });
    expect(remembered()).toHaveLength(2);
  });
});

describe('the payments of the person', () => {
  async function withPayments() {
    const { gateway } = await setUp();
    for (const amountInCents of [100, 200, 300]) {
      await gateway.startPayment(
        { payerId: 'usr_000000000001', amountInCents, returnUrl: 'https://shop' },
        `key-${amountInCents}`,
      );
    }
    return gateway;
  }

  it('are listed page after page, all of them or those with one status', async () => {
    const gateway = await withPayments();
    const list = new ListMyPayments(gateway);
    const amounts = async (after?: string, status?: Status) => {
      const page = await list.execute(status, after);
      return page.kind === 'done' ? page.value.items.map(({ amountInCents }) => amountInCents) : [];
    };
    expect([await amounts(), await amounts('2')]).toEqual([[300, 200], [100]]);
    gateway.settle('pay_000000000001', { status: 'SUCCEEDED' });
    expect([await amounts(undefined, 'SUCCEEDED'), await amounts(undefined, 'FAILED')]).toEqual([[100], []]);
  });

  it('have a receipt once they have succeeded, not before', async () => {
    const gateway = await withPayments();
    const readReceipt = new ReadReceipt(gateway);
    expect(await readReceipt.execute('pay_000000000001')).toEqual({ kind: 'done', value: undefined });
    gateway.settle('pay_000000000001', { status: 'SUCCEEDED' });
    expect(await readReceipt.execute('pay_000000000001')).toMatchObject({
      value: { payment: { amountInCents: 100 }, payer: { firstName: 'Alex' } },
    });
    expect(await readReceipt.execute('pay_none')).toMatchObject({ failure: { kind: 'notFound' } });
  });
});
