import { randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, test } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';

const newPerson = () => ({
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: `ada.${randomUUID()}@example.com`,
  password: `a sentence is easier ${randomUUID()}`,
});
const signUp = (request: APIRequestContext, data: object, key = newKey()) =>
  request.post('/accounts', { headers: { 'Idempotency-Key': key }, data });

test.describe('POST /accounts — contract checks', () => {
  test('creates the payer, without the password in the answer; the same key replays', async ({ request }) => {
    const [person, key] = [newPerson(), newKey()];
    const res = await signUp(request, person, key);
    expect(res.status(), await res.text()).toBe(201);
    expect(res.headers()['idempotent-replayed']).toBe('false');
    expect(res.headers()['set-cookie']).toBeUndefined(); // opens no session
    const user = await res.json();
    expect(validateAgainst('User', user)).toEqual([]);
    const { password, ...identity } = person;
    expect(user).toMatchObject(identity);
    expect(JSON.stringify(user)).not.toContain(password);

    const replay = await signUp(request, person, key);
    expect([replay.status(), replay.headers()['idempotent-replayed']]).toEqual([201, 'true']);
    expect(await replay.json()).toEqual(user);
  });

  test('409 for an e-mail already used, in another case too; 422 for a key used with another password', async ({
    request,
  }) => {
    const [person, key] = [newPerson(), newKey()];
    expect((await signUp(request, person, key)).status()).toBe(201);
    for (const [res, status, code] of [
      [await signUp(request, { ...person, email: person.email.toUpperCase() }), 409, 'EMAIL_ALREADY_USED'],
      [await signUp(request, { ...person, password: newPerson().password }, key), 422, 'IDEMPOTENCY_KEY_REUSED'],
      [
        await request.post('/users', { headers: { 'Idempotency-Key': key }, data: identityOf(person) }),
        422,
        'IDEMPOTENCY_KEY_REUSED',
      ],
      [await request.post('/accounts', { data: newPerson() }), 400, 'IDEMPOTENCY_KEY_REQUIRED'],
    ] as const) {
      const body = await res.json();
      expect([res.status(), body.code]).toEqual([status, code]);
      expect(validateAgainst('Error', body)).toEqual([]);
    }
  });

  for (const [what, change, status] of [
    ['a password of 11 characters', { password: 'x'.repeat(11) }, 400],
    ['a password of 12 characters', { password: 'x'.repeat(12) }, 201],
    ['a password of 128 characters outside the basic plane', { password: '\u{1F511}'.repeat(128) }, 201],
    ['a password of 129 characters', { password: 'x'.repeat(129) }, 400],
    ['no password', { password: undefined }, 400],
    ['an unknown field', { role: 'admin' }, 400],
  ] as const) {
    test(`${what}: ${status}`, async ({ request }) => {
      const res = await signUp(request, { ...newPerson(), ...change });
      expect(res.status(), await res.text()).toBe(status);
      if (status === 400) expect((await res.json()).code).toBe('VALIDATION_ERROR');
    });
  }
});

const identityOf = ({ firstName, lastName, email }: ReturnType<typeof newPerson>) => ({ firstName, lastName, email });
