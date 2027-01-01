import { randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, test } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { asAdmin, asNewUser, cookieFrom } from '@support/sessions';

/** Signs up with a password, like a person. */
async function newAccount(request: APIRequestContext) {
  const [email, password] = [`ada.${randomUUID()}@example.com`, `a sentence is easier ${randomUUID()}`];
  const data = { firstName: 'Ada', lastName: 'Lovelace', email, password };
  const res = await request.post('/accounts', { headers: { 'Idempotency-Key': newKey() }, data });
  expect(res.status(), await res.text()).toBe(201);
  return { email, password, payerId: ((await res.json()) as { id: string }).id };
}
const signIn = (request: APIRequestContext, data: object) => request.post('/session', { data });
const read = (request: APIRequestContext, Cookie: string) => request.get('/session', { headers: { Cookie } });

test.describe('Session API — contract checks', () => {
  test('sign up, sign in, read the session, sign out', async ({ request }) => {
    const { email, password, payerId } = await newAccount(request);
    const res = await signIn(request, { email: email.toUpperCase(), password });
    expect(res.status(), await res.text()).toBe(200);
    const session = await res.json();
    expect(validateAgainst('Session', session)).toEqual([]);
    expect(session).toMatchObject({ role: 'user', email, payerId });
    const cookie = cookieFrom(res.headers()['set-cookie']);

    const seen = await read(request, cookie);
    expect([seen.status(), await seen.json()]).toEqual([200, session]);
    const out = await request.delete('/session', { headers: { Cookie: cookie } });
    expect([out.status(), await out.text()]).toEqual([204, '']);
    expect((await read(request, cookie)).status()).toBe(401);
  });

  test('a sign-in opens another session, whatever cookie comes with it (no session fixation)', async ({ request }) => {
    const { email, password } = await newAccount(request);
    const chosen = `session=${'A'.repeat(43)}`;
    const first = await request.post('/session', { data: { email, password }, headers: { Cookie: chosen } });
    const second = await signIn(request, { email, password });
    const cookies = [first, second].map(res => cookieFrom(res.headers()['set-cookie']));
    expect(new Set([chosen, ...cookies]).size).toBe(3);
    for (const cookie of cookies) expect((await read(request, cookie)).status()).toBe(200);
    expect((await read(request, chosen)).status()).toBe(401);
  });

  test('wrong password and unknown e-mail: the same 401, byte for byte', async ({ request }) => {
    const { email, password } = await newAccount(request);
    const wrong = await signIn(request, { email, password: `${password}!` });
    const unknown = await signIn(request, { email: `nobody.${email}`, password });
    expect([wrong.status(), unknown.status()]).toEqual([401, 401]);
    expect(await wrong.text()).toBe(await unknown.text());
    expect(validateAgainst('Error', await wrong.json())).toEqual([]);
    expect((await wrong.json()).code).toBe('INVALID_CREDENTIALS');
    expect(wrong.headers()['set-cookie']).toBeUndefined();
  });

  test('the 11th attempt in a row: 429 with Retry-After, even with the right password', async ({ request }) => {
    const { email, password } = await newAccount(request);
    const wrong = await Promise.all(Array.from({ length: 10 }, () => signIn(request, { email, password: 'wrong' })));
    expect(new Set(wrong.map(r => r.status()))).toEqual(new Set([401]));
    const res = await signIn(request, { email, password });
    expect([res.status(), (await res.json()).code]).toEqual([429, 'TOO_MANY_ATTEMPTS']);
    expect(validateAgainst('Error', await res.json())).toEqual([]);
    expect(Number(res.headers()['retry-after'])).toBeGreaterThan(800);
    expect(Number(res.headers()['retry-after'])).toBeLessThanOrEqual(900);
  });

  for (const [what, data] of [
    ['no password', { email: 'ada@example.com' }],
    ['no e-mail', { password: 'x' }],
    ['a password of 129 characters', { email: 'ada@example.com', password: 'x'.repeat(129) }],
    ['an unknown field', { email: 'ada@example.com', password: 'x', role: 'admin' }],
  ] as const) {
    test(`${what}: 400`, async ({ request }) => {
      const res = await signIn(request, data);
      expect([res.status(), (await res.json()).code]).toEqual([400, 'VALIDATION_ERROR']);
    });
  }

  test(
    'the sessions of the tests: a new user with its payer, an admin without one',
    { tag: '@test-session' },
    async ({ request }) => {
      const [user, admin] = [await asNewUser(request), await asAdmin(request)];
      const seen = await (await read(request, user.headers.Cookie)).json();
      expect(seen).toMatchObject({ role: 'user', payerId: user.payerId, accountId: user.accountId });
      const adminSeen = await (await read(request, admin.headers.Cookie)).json();
      expect(validateAgainst('Session', adminSeen)).toEqual([]);
      expect(adminSeen).toMatchObject({ role: 'admin', accountId: admin.accountId });
      expect(adminSeen).not.toHaveProperty('payerId');
    },
  );
});

test.describe('PUT /account/password — contract checks', () => {
  const NEXT = 'another sentence to remember';
  const change = (request: APIRequestContext, Cookie: string, currentPassword: string, newPassword = NEXT) =>
    request.put('/account/password', { headers: { Cookie }, data: { currentPassword, newPassword } });
  const signedIn = async (request: APIRequestContext) => {
    const { email, password } = await newAccount(request);
    const open = async () => cookieFrom((await signIn(request, { email, password })).headers()['set-cookie']);
    return { email, password, here: await open(), elsewhere: await open() };
  };

  test('204 without a body; the new password signs in, the other sessions are over, this one is not', async ({
    request,
  }) => {
    const { email, password, here, elsewhere } = await signedIn(request);
    const res = await change(request, here, password);
    expect([res.status(), await res.text()]).toEqual([204, '']);
    expect(res.headers()).toMatchObject({ 'cache-control': 'no-store', 'x-request-id': expect.any(String) });
    expect((await read(request, here)).status()).toBe(200);
    expect((await read(request, elsewhere)).status()).toBe(401);
    expect((await signIn(request, { email, password })).status()).toBe(401);
    expect((await signIn(request, { email, password: NEXT })).status()).toBe(200);
  });

  test('a wrong current password: 401 INVALID_CREDENTIALS, and the session is still there', async ({ request }) => {
    const { password, here } = await signedIn(request);
    const res = await change(request, here, `${password}!`);
    expect([res.status(), (await res.json()).code]).toEqual([401, 'INVALID_CREDENTIALS']);
    expect(validateAgainst('Error', await res.json())).toEqual([]);
    expect((await read(request, here)).status()).toBe(200);
  });

  test('a new password too short: 400, without a word of what was typed', async ({ request }) => {
    const { password, here } = await signedIn(request);
    const res = await change(request, here, password, 'too short');
    expect([res.status(), (await res.json()).code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(await res.text()).not.toContain('too short');
  });

  test('an admin: 403', { tag: '@test-session' }, async ({ request }) => {
    const { headers } = await asAdmin(request);
    const res = await request.put('/account/password', {
      headers,
      data: { currentPassword: 'a sentence is easier', newPassword: NEXT },
    });
    expect([res.status(), (await res.json()).code]).toEqual([403, 'FORBIDDEN']);
  });
});
