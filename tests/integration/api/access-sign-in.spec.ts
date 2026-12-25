import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, test } from '@playwright/test';
import { newKey } from '@support/keys';
import { aPayment, newPayin, pay, type PayinBody } from '@support/payins';
import { asAdmin, asNewUser, asPayer, cookieFrom } from '@support/sessions';

// Attacks on the sign-in and on what a session gives (docs/adr/0014-accounts-sessions-authorisation.md).

async function newAccount(request: APIRequestContext) {
  const [email, password] = [`eve.${randomUUID()}@example.com`, randomBytes(24).toString('base64url')];
  const data = { firstName: 'Eve', lastName: 'Smith', email, password };
  const res = await request.post('/accounts', { headers: { 'Idempotency-Key': newKey() }, data });
  expect(res.status()).toBe(201);
  return { email, password };
}
const signIn = (request: APIRequestContext, data: object, headers: Record<string, string> = {}) =>
  request.post('/session', { data, headers });
const statusWith = async (request: APIRequestContext, Cookie: string) =>
  (await request.get('/session', { headers: { Cookie } })).status();

test.describe('Attacks on the sign-in', () => {
  test('20 guesses at once, the e-mail written in 20 ways: 10 are compared, the others refused, the right one too', async ({
    request,
  }) => {
    const { email, password } = await newAccount(request);
    const written = (i: number) => email.slice(0, i % 4).toUpperCase() + email.slice(i % 4);
    const guesses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => signIn(request, { email: written(i), password: `guess ${i}` })),
    );
    const statuses = guesses.map(res => res.status()).sort();
    expect(statuses).toEqual([...Array<number>(10).fill(401), ...Array<number>(10).fill(429)]);
    expect((await signIn(request, { email, password })).status()).toBe(429);
  });

  test('a token that is almost the right one, or its hash, opens nothing', async ({ request }) => {
    const { headers } = await asNewUser(request);
    const token = headers.Cookie.slice('session='.length);
    const [first = '', last = ''] = [token[0], token.at(-1)];
    const other = (character: string) => (character === 'A' ? 'B' : 'A');
    const nextOf = (character: string) => (character === 'z' ? 'y' : String.fromCharCode(character.charCodeAt(0) + 1));
    for (const [what, forged] of [
      ['first character changed', other(first) + token.slice(1)],
      ['last character changed', token.slice(0, -1) + other(last)],
      // the last character of 43 has 2 bits that decode to nothing: the text is compared, not the bytes
      ['same bytes, perhaps, written otherwise', token.slice(0, -1) + nextOf(last)],
      ['one character less', token.slice(0, -1)],
      ['one character more', `${token}A`],
      ['its hash, which the database has', createHash('sha256').update(token).digest('base64url')],
      ['between quotes', `"${token}"`],
    ] as const) {
      expect.soft(await statusWith(request, `session=${forged}`), what).toBe(401);
    }
    expect(await statusWith(request, headers.Cookie)).toBe(200);
  });

  test('signing in with the live session of somebody else in the browser: a new one, and theirs stays theirs', async ({
    request,
  }) => {
    const [victim, attacker] = [await newAccount(request), await asNewUser(request)];
    const res = await signIn(request, victim, attacker.headers);
    expect(res.status()).toBe(200);
    const opened = cookieFrom(res.headers()['set-cookie']);
    expect(opened).not.toBe(attacker.headers.Cookie);
    const seen = await request.get('/session', { headers: attacker.headers });
    expect(await seen.json()).toMatchObject({ payerId: attacker.payerId });
    expect(await statusWith(request, opened)).toBe(200);
  });

  // what a form of another site can send without asking, from a browser too old to add Sec-Fetch-Site
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
    test(`a sign-in sent as ${type} opens nothing`, async ({ request }) => {
      const { email, password } = await newAccount(request);
      const res = await request.post('/session', {
        headers: { 'Content-Type': type },
        data: Buffer.from(JSON.stringify({ email, password })),
      });
      expect([res.status(), (await res.json()).code]).toEqual([400, 'VALIDATION_ERROR']);
      expect(res.headers()['set-cookie']).toBeUndefined();
    });
  }

  for (const path of ['/session', '/accounts']) {
    test(`POST ${path} with a role hidden in __proto__: refused`, async ({ request }) => {
      const person = { firstName: 'Eve', lastName: 'Smith' };
      const body = { ...(path === '/accounts' ? person : {}), email: 'eve@example.com', password: 'x'.repeat(12) };
      const raw = JSON.stringify(body).replace('{', '{"__proto__":{"role":"admin"},');
      const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': newKey() };
      const res = await request.post(path, { headers, data: Buffer.from(raw) });
      expect([res.status(), (await res.json()).code]).toEqual([400, 'VALIDATION_ERROR']);
    });
  }
});

test.describe('Attacks on what belongs to somebody else', () => {
  test(
    'the cursor of the list of somebody else, or of an admin: a place in my list, never theirs',
    { tag: '@test-session' },
    async ({ request }) => {
      const mine = await newPayin(request);
      const theirs = await asNewUser(request);
      for (let i = 0; i < 3; i++) await pay(request, aPayment(theirs.payerId), theirs.headers);
      const { headers: admin } = await asAdmin(request);
      for (const [path, headers] of [
        ['/payins?limit=1', theirs.headers],
        [`/admin/payins?limit=1&payerId=${theirs.payerId}`, admin],
      ] as const) {
        const { nextCursor } = await (await request.get(path, { headers })).json();
        expect(nextCursor).toBeDefined();
        const res = await request.get(`/payins?cursor=${nextCursor}`, { headers: mine.owner.headers });
        expect(res.status()).toBe(200);
        const { items } = (await res.json()) as { items: readonly PayinBody[] };
        expect(items.map(({ id }) => id)).toEqual([mine.payin.id]); // the oldest of all: after any cursor
      }
    },
  );

  test('the Idempotency-Key of somebody else with my own payment: refused without a word about theirs', async ({
    request,
  }) => {
    const key = newKey();
    const { payin: theirs, owner } = await newPayin(request, { 'Idempotency-Key': key });
    const me = await asNewUser(request);
    const res = await pay(request, aPayment(me.payerId), { ...me.headers, 'Idempotency-Key': key });
    expect([res.status(), (await res.json()).code]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    for (const secret of [theirs.id, theirs.providerPayinId, owner.payerId]) {
      expect(await res.text()).not.toContain(secret);
    }
    const mine = await request.get('/payins', { headers: me.headers });
    expect(await mine.json()).toEqual({ items: [] });
    const replay = await pay(request, aPayment(owner.payerId), { ...owner.headers, 'Idempotency-Key': key });
    expect([replay.status(), (await replay.json()).id]).toEqual([201, theirs.id]);
  });

  test(
    'signing out one session of a person leaves the others, and closes nothing of somebody else',
    { tag: '@test-session' },
    async ({ request }) => {
      const me = await asNewUser(request);
      const [again, other] = [await asPayer(request, me.payerId), await asNewUser(request)];
      expect((await request.delete('/session', { headers: me.headers })).status()).toBe(204);
      expect(await statusWith(request, me.headers.Cookie)).toBe(401);
      expect(await statusWith(request, again.headers.Cookie)).toBe(200);
      expect(await statusWith(request, other.headers.Cookie)).toBe(200);
    },
  );
});
