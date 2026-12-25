import { ChangePassword } from './change-password';
import { FakeGateway } from './fake-gateway';
import { PaymentsFailure } from './payments-gateway';

const password = 'a sentence is easier';
const next = 'another sentence to remember';
const alex = { firstName: 'Alex', lastName: 'Smith', email: 'alex@example.com', password };

async function setUp() {
  const gateway = new FakeGateway();
  await gateway.createAccount(alex, 'a-key');
  await gateway.signIn(alex);
  const changePassword = new ChangePassword(gateway);
  return {
    gateway,
    change: (typed = password, chosen = next) => changePassword.execute({ current: typed, next: chosen }),
  };
}

describe('ChangePassword', () => {
  it('the new password signs in, the old one does not', async () => {
    const { gateway, change } = await setUp();
    expect(await change()).toEqual({ kind: 'changed' });
    await expect(gateway.signIn(alex)).rejects.toMatchObject({ kind: 'wrongCredentials' });
    expect(await gateway.signIn({ ...alex, password: next })).toMatchObject({ email: alex.email });
  });

  it('a wrong current password is a mistake in its field', async () => {
    const { change } = await setUp();
    expect(await change('not this one')).toEqual({ kind: 'invalid', problems: { current: 'invalid' } });
  });

  it('a password that cannot be accepted: the API is not called', async () => {
    const { gateway, change } = await setUp();
    gateway.failNext(new PaymentsFailure('unavailable'));
    expect(await change(password, 'too short')).toEqual({ kind: 'invalid', problems: { next: 'tooShort' } });
    expect(await change()).toMatchObject({ kind: 'failed', failure: { kind: 'unavailable' } }); // the one that was waiting
  });

  it('no answer: said as it is, nobody knows whether it was changed', async () => {
    const { gateway, change } = await setUp();
    gateway.failNext(new PaymentsFailure('unreachable'));
    expect(await change()).toMatchObject({ kind: 'failed', failure: { kind: 'unreachable' } });
  });
});
