import { FakeGateway } from './fake-gateway';
import { FindPayer } from './find-payer';
import { PaymentsFailure } from './payments-gateway';
import { RegisterPayer } from './register-payer';

const draft = { firstName: 'Alex', lastName: 'Smith', email: 'alex.smith@example.com' };

function setUp() {
  const gateway = new FakeGateway();
  let keys = 0;
  return {
    gateway,
    registerPayer: new RegisterPayer(gateway, () => `key-${++keys}`),
    findPayer: new FindPayer(gateway),
  };
}

describe('RegisterPayer', () => {
  it('registers valid details and gives the payer back', async () => {
    const { registerPayer } = setUp();
    expect(await registerPayer.execute(draft)).toEqual({
      kind: 'registered',
      payer: { id: 'usr_000000000001', ...draft },
    });
  });

  it('calls nobody when the details cannot be accepted', async () => {
    const { gateway, registerPayer } = setUp();
    expect(await registerPayer.execute({ ...draft, email: '' })).toEqual({
      kind: 'invalid',
      problems: { email: 'missing' },
    });
    expect(gateway.keys).toEqual([]);
  });

  it('tries the same details again with the same key, after any failure or a success', async () => {
    const { gateway, registerPayer } = setUp();
    const failure = new PaymentsFailure('unreachable');
    gateway.failNext(failure);
    expect(await registerPayer.execute(draft)).toEqual({ kind: 'failed', failure });
    const first = await registerPayer.execute(draft);
    expect(await registerPayer.execute({ ...draft, firstName: ' Alex ' })).toEqual(first);
    expect(gateway.keys).toEqual(['key-1', 'key-1', 'key-1']);
  });

  it('takes a new key when the details are corrected', async () => {
    const { gateway, registerPayer } = setUp();
    gateway.failNext(new PaymentsFailure('refused'));
    await registerPayer.execute(draft);
    await registerPayer.execute({ ...draft, lastName: 'Smyth' });
    expect(gateway.keys).toEqual(['key-1', 'key-2']);
  });

  it('takes a new key when the API says that this one was used for something else', async () => {
    const { gateway, registerPayer } = setUp();
    gateway.failNext(new PaymentsFailure('keyReused'));
    await registerPayer.execute(draft);
    await registerPayer.execute(draft);
    expect(gateway.keys).toEqual(['key-1', 'key-2']);
  });

  it('does not hide a bug behind a failure message', async () => {
    const registerPayer = new RegisterPayer(new FakeGateway(), () => {
      throw new TypeError('bug');
    });
    await expect(registerPayer.execute(draft)).rejects.toThrow('bug');
  });
});

describe('FindPayer', () => {
  it('finds a registered payer, and says when there is none', async () => {
    const { registerPayer, findPayer } = setUp();
    await registerPayer.execute(draft);
    expect(await findPayer.execute('usr_000000000001')).toMatchObject({ kind: 'found', payer: draft });
    expect(await findPayer.execute('usr_none')).toMatchObject({ kind: 'failed', failure: { kind: 'notFound' } });
  });
});
