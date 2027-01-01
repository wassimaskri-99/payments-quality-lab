import { type APIRequestContext, test, expect } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';

// Smoke suite: the few checks that prove an environment is alive and usable.
// Runs against ANY deployed environment (test, preprod, prod) through TARGET_URL:
// no test hooks, no WireMock, no data seeding, no admin - only the public API, with an account of its own.
// Addresses without a leading "/": the API can be under a path of its site (TARGET_URL=https://demo.example.com/api).

const newPerson = () => ({
  firstName: 'Smoke',
  lastName: 'Test',
  email: `smoke+${randomUUID()}@example.com`,
  password: randomBytes(24).toString('base64url'), // of this run only, written nowhere
});
const signUp = (request: APIRequestContext, data: object, key = randomUUID()) =>
  request.post('accounts', { headers: { 'Idempotency-Key': key }, data });

/** The header of a new session. By hand: the cookie is Secure, and an environment can still be reached over http. */
async function signIn(request: APIRequestContext, { email, password }: ReturnType<typeof newPerson>) {
  const res = await request.post('session', { data: { email, password } });
  expect(res.status()).toBe(200);
  const [Cookie = ''] = String(res.headers()['set-cookie']).split(';');
  expect(Cookie.startsWith('session=')).toBe(true); // not a match on the value: a failure would print the token
  return { Cookie };
}

test.describe('smoke', () => {
  test('health: up, and reports which provider and event bus it uses', async ({ request }) => {
    const res = await request.get('health');
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('ok');
    expect(['mock', 'sandbox']).toContain(body.providerMode);
    expect(['kafka', 'memory']).toContain(body.eventBus);
  });

  test('ready: the service can do its job, and the X-Request-Id sent comes back', async ({ request }) => {
    const requestId = randomUUID();
    const res = await request.get('ready', { headers: { 'X-Request-Id': requestId } });
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('ready');
    expect(res.headers()['x-request-id']).toBe(requestId);
  });

  test('account: sign up, replay with the same key, sign in, read my profile, sign out', async ({ request }) => {
    const [person, key] = [newPerson(), randomUUID()];
    const created = await signUp(request, person, key);
    expect(created.status()).toBe(201);
    const payer = await created.json();

    const replay = await signUp(request, person, key);
    expect(replay.status()).toBe(201);
    expect(replay.headers()['idempotent-replayed']).toBe('true');
    expect((await replay.json()).id).toBe(payer.id);

    const headers = await signIn(request, person);
    const session = await request.get('session', { headers });
    expect(await session.json()).toMatchObject({ role: 'user', payerId: payer.id });
    const read = await request.get(`users/${payer.id}`, { headers });
    expect(read.status()).toBe(200);
    expect(await read.json()).toEqual(payer);

    expect((await request.delete('session', { headers })).status()).toBe(204);
    expect((await request.get(`users/${payer.id}`, { headers })).status()).toBe(401);
  });

  test('webhook: a notification is accepted once, the retry is a duplicate', async ({ request }) => {
    const url = `hooks/mangopay?EventType=PAYIN_NORMAL_SUCCEEDED&RessourceId=smoke_${Date.now()}&Date=1765980000`;
    expect((await (await request.get(url)).json()).status).toBe('published');
    expect((await (await request.get(url)).json()).status).toBe('duplicate');
  });

  test('errors keep the contract shape: no session is 401, unknown payer is 404 { code, message }', async ({
    request,
  }) => {
    const nobody = await request.get('users/usr_000000000000');
    expect(nobody.status()).toBe(401);
    expect(await nobody.json()).toEqual({ code: 'UNAUTHENTICATED', message: expect.any(String) });

    const person = newPerson();
    expect((await signUp(request, person)).status()).toBe(201);
    const headers = await signIn(request, person);
    const res = await request.get('users/usr_000000000000', { headers });
    expect(res.status()).toBe(404);
    expect(await res.json()).toEqual({ code: 'NOT_FOUND', message: expect.any(String) });
    expect((await request.delete('session', { headers })).status()).toBe(204);
  });
});
