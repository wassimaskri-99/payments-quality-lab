import { FAKE_DATE, FakeGateway } from './fake-gateway';
import { FindPayer } from './find-payer';
import { PaymentsFailure } from './payments-gateway';
import { SignUp } from './sign-up';

const details = { firstName: 'Alex', lastName: 'Smith', email: 'alex.smith@example.com' };
const draft = { ...details, password: 'a sentence is easier' };

function setUp() {
  const gateway = new FakeGateway();
  let keys = 0;
  return {
    gateway,
    signUp: new SignUp(gateway, () => `key-${++keys}`),
    findPayer: new FindPayer(gateway),
  };
}

describe('SignUp', () => {
  it('creates the account and gives the payer back', async () => {
    const { signUp } = setUp();
    expect(await signUp.execute(draft)).toEqual({
      kind: 'created',
      payer: { id: 'usr_000000000001', ...details, createdAt: FAKE_DATE },
    });
  });

  it('calls nobody when the details cannot be accepted', async () => {
    const { gateway, signUp } = setUp();
    expect(await signUp.execute({ ...draft, email: '' })).toEqual({
      kind: 'invalid',
      problems: { email: 'missing' },
    });
    expect(gateway.keys).toEqual([]);
  });

  it('tries the same details again with the same key, after any failure or a success', async () => {
    const { gateway, signUp } = setUp();
    const failure = new PaymentsFailure('unreachable');
    gateway.failNext(failure);
    expect(await signUp.execute(draft)).toEqual({ kind: 'failed', failure });
    const first = await signUp.execute(draft);
    expect(await signUp.execute({ ...draft, firstName: ' Alex ' })).toEqual(first);
    expect(gateway.keys).toEqual(['key-1', 'key-1', 'key-1']);
  });

  it('takes a new key when the details are corrected', async () => {
    const { gateway, signUp } = setUp();
    gateway.failNext(new PaymentsFailure('refused'));
    await signUp.execute(draft);
    await signUp.execute({ ...draft, lastName: 'Smyth' });
    expect(gateway.keys).toEqual(['key-1', 'key-2']);
  });

  it('takes a new key when the API says that this one was used for something else', async () => {
    const { gateway, signUp } = setUp();
    gateway.failNext(new PaymentsFailure('keyReused'));
    await signUp.execute(draft);
    await signUp.execute(draft);
    expect(gateway.keys).toEqual(['key-1', 'key-2']);
  });

  it('another password after a lost answer: a new key, then the person is told that the account exists', async () => {
    const { gateway, signUp } = setUp();
    await signUp.execute(draft); // done, but suppose that the answer was lost
    const changed = { ...draft, password: 'another sentence' };
    expect(await signUp.execute(changed)).toMatchObject({ failure: { kind: 'keyReused' } });
    expect(await signUp.execute(changed)).toMatchObject({ failure: { kind: 'emailTaken' } });
    expect(gateway.keys).toEqual(['key-1', 'key-1', 'key-2']);
  });

  it('does not remember the password', async () => {
    const { signUp } = setUp();
    await signUp.execute(draft);
    expect(JSON.stringify(signUp)).not.toContain(draft.password);
  });

  it('does not hide a bug behind a failure message', async () => {
    const signUp = new SignUp(new FakeGateway(), () => {
      throw new TypeError('bug');
    });
    await expect(signUp.execute(draft)).rejects.toThrow('bug');
  });
});

describe('FindPayer', () => {
  it('finds a registered payer, and says when there is none', async () => {
    const { signUp, findPayer } = setUp();
    await signUp.execute(draft);
    expect(await findPayer.execute('usr_000000000001')).toMatchObject({ kind: 'done', value: details });
    expect(await findPayer.execute('usr_none')).toMatchObject({ kind: 'failed', failure: { kind: 'notFound' } });
  });
});
