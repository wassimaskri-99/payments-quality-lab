import { randomBytes, randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, type PlaywrightWorkerArgs } from '@playwright/test';
import type { FastifyInstance } from 'fastify';
import { newKey } from './keys';

/** A signed-in caller. The header is written by hand: the cookie is Secure, no HTTP client would send it back here. */
export interface SignedIn {
  readonly headers: { readonly Cookie: string };
  readonly accountId: string;
}
export interface SignedInUser extends SignedIn {
  readonly payerId: string;
}

/**
 * A caller without any session. Playwright keeps the cookies of the answers, and sends them back when a request has no Cookie
 * header: the `request` that opened a session is never nobody again.
 */
export const asNobody = (playwright: Playwright, baseURL: string | undefined): Promise<APIRequestContext> =>
  playwright.request.newContext(baseURL === undefined ? {} : { baseURL });
type Playwright = PlaywrightWorkerArgs['playwright'];

/** `session=<token>` of an answer that opens a session. */
export const cookieFrom = (setCookie: string | string[] | undefined): string => {
  const [cookie = ''] = String(setCookie).split(';');
  expect(cookie).toMatch(/^session=[A-Za-z0-9_-]{43}$/);
  return cookie;
};

type SessionRequest = { readonly role: 'user'; readonly payerId: string } | { readonly role: 'admin' };

/** POST /__test/sessions (TEST_SESSIONS=1): without a password, because scrypt takes 164 ms. */
async function open(request: APIRequestContext, data: SessionRequest): Promise<SignedIn> {
  const res = await request.post('/__test/sessions', { data });
  expect(res.status(), await res.text()).toBe(201);
  const { accountId } = (await res.json()) as { accountId: string };
  return { headers: { Cookie: cookieFrom(res.headers()['set-cookie']) }, accountId };
}

/** The session of a payer that exists. The test carries the tag @test-session, like those with `asAdmin`. */
export const asPayer = async (request: APIRequestContext, payerId: string): Promise<SignedInUser> => ({
  ...(await open(request, { role: 'user', payerId })),
  payerId,
});

/** A deployed environment gives no session without a password: signs up and signs in like a person. */
async function asNewPerson(request: APIRequestContext): Promise<SignedInUser> {
  const credentials = { email: `alex.${randomUUID()}@example.com`, password: randomBytes(24).toString('base64url') };
  const data = { firstName: 'Alex', lastName: 'Smith', ...credentials };
  const signedUp = await request.post('/accounts', { headers: { 'Idempotency-Key': newKey() }, data });
  expect(signedUp.status()).toBe(201);
  const signedIn = await request.post('/session', { data: credentials });
  expect(signedIn.status()).toBe(200);
  const { accountId, payerId } = (await signedIn.json()) as { accountId: string; payerId: string };
  return { headers: { Cookie: cookieFrom(signedIn.headers()['set-cookie']) }, accountId, payerId };
}

/** A new payer, signed in. Registered with POST /users, except on a deployed environment (TARGET_URL). */
export async function asNewUser(request: APIRequestContext): Promise<SignedInUser> {
  if (process.env.TARGET_URL && process.env.TEST_SESSIONS !== '1') return asNewPerson(request);
  const data = { firstName: 'Alex', lastName: 'Smith', email: 'alex.smith@example.com' };
  const res = await request.post('/users', { headers: { 'Idempotency-Key': newKey() }, data });
  expect(res.status(), await res.text()).toBe(201);
  return asPayer(request, ((await res.json()) as { id: string }).id);
}

export const asAdmin = (request: APIRequestContext): Promise<SignedIn> => open(request, { role: 'admin' });

/** The same for an app that a test builds itself, with TEST_HOOKS=1 and TEST_SESSIONS=1. */
export async function signedInOn(app: FastifyInstance, payload: SessionRequest): Promise<{ cookie: string }> {
  const res = await app.inject({ method: 'POST', url: '/__test/sessions', payload });
  expect(res.statusCode, res.body).toBe(201);
  return { cookie: cookieFrom(res.headers['set-cookie']) };
}

/** The same for an API at this address, with TEST_HOOKS=1 and TEST_SESSIONS=1. */
export async function signedInAt(url: string, session: SessionRequest): Promise<{ cookie: string }> {
  const headers = { 'Content-Type': 'application/json' };
  const res = await fetch(`${url}/__test/sessions`, { method: 'POST', headers, body: JSON.stringify(session) });
  expect(res.status).toBe(201);
  return { cookie: cookieFrom(res.headers.getSetCookie()) };
}
