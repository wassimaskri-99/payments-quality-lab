import { type APIRequestContext, expect } from '@playwright/test';
import type { FastifyInstance } from 'fastify';
import { newPayer } from './payins';

/** A signed-in caller. The header is written by hand: the cookie is Secure, no HTTP client would send it back here. */
export interface SignedIn {
  readonly headers: { readonly Cookie: string };
  readonly accountId: string;
}
export interface SignedInUser extends SignedIn {
  readonly payerId: string;
}

/** `session=<token>` of an answer that opens a session. */
export const cookieFrom = (setCookie: string | string[] | undefined): string => {
  const [cookie = ''] = String(setCookie).split(';');
  expect(cookie).toMatch(/^session=[A-Za-z0-9_-]{43}$/);
  return cookie;
};

type SessionRequest = { readonly role: 'user'; readonly payerId: string } | { readonly role: 'admin' };

/** POST /__test/sessions (TEST_HOOKS=1): without a password, because scrypt takes 164 ms. */
async function open(request: APIRequestContext, data: SessionRequest): Promise<SignedIn> {
  const res = await request.post('/__test/sessions', { data });
  expect(res.status(), await res.text()).toBe(201);
  const { accountId } = (await res.json()) as { accountId: string };
  return { headers: { Cookie: cookieFrom(res.headers()['set-cookie']) }, accountId };
}

/** The session of a payer that exists. */
export const asPayer = async (request: APIRequestContext, payerId: string): Promise<SignedInUser> => ({
  ...(await open(request, { role: 'user', payerId })),
  payerId,
});

export const asNewUser = async (request: APIRequestContext): Promise<SignedInUser> =>
  asPayer(request, await newPayer(request));

export const asAdmin = (request: APIRequestContext): Promise<SignedIn> => open(request, { role: 'admin' });

/** The same for an app that a test builds itself, with TEST_HOOKS=1. */
export async function signedInOn(app: FastifyInstance, payload: SessionRequest): Promise<{ cookie: string }> {
  const res = await app.inject({ method: 'POST', url: '/__test/sessions', payload });
  expect(res.statusCode, res.body).toBe(201);
  return { cookie: cookieFrom(res.headers['set-cookie']) };
}
