import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { Verifier } from '@pact-foundation/pact';
import { asAdmin, asPayer, type SignedIn } from '@support/sessions';

// PROVIDER side: replays every interaction of the contract against the real payments-api
// (running in mock mode) and fails if the API no longer gives the consumer what it relies on.
const PACT_FILE = path.resolve('pacts/checkout-client-payments-api.json');

const post = (api: string, p: string, body: object, headers: Record<string, string> = {}) =>
  fetch(`${api}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const ADA = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  password: 'a sentence is easier', // the example of the contract
};

interface Interaction {
  readonly request: { readonly headers?: Readonly<Record<string, string>> };
}

// The provider keeps the keys from one interaction to the next: a key used twice is refused with 422, rightly.
test('each interaction has its own Idempotency-Key', () => {
  const { interactions } = JSON.parse(readFileSync(PACT_FILE, 'utf8')) as { interactions: Interaction[] };
  const keys = interactions.flatMap(({ request }) => request.headers?.['Idempotency-Key'] ?? []);
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([]);
});

test('payments-api honours the checkout-client contract', async ({ baseURL, request }) => {
  test.setTimeout(60_000);
  const api = baseURL!; // the API started by playwright.config.ts
  expect(existsSync(PACT_FILE), 'run the consumer contract tests first').toBe(true);

  // The consumer does not write the cookie, a browser sends it alone: the states say who is signed in, this test adds it.
  let signedIn: SignedIn | undefined;
  const payerExists = async () => {
    const payer = { id: 'usr_0123456789ab', firstName: 'Wassim', lastName: 'Askri', email: 'wassim@example.com' };
    const res = await post(api, '/__test/users', payer);
    if (!res.ok) throw new Error(`seed failed: ${res.status}`);
  };

  await new Verifier({
    provider: 'payments-api',
    providerBaseUrl: api,
    pactUrls: [PACT_FILE],
    logLevel: 'warn',
    beforeEach: async () => void (signedIn = undefined),
    requestFilter: (req: IncomingMessage, _res: unknown, next: () => void) => {
      if (signedIn) req.headers['cookie'] = signedIn.headers.Cookie;
      next();
    },
    stateHandlers: {
      'usr_0123456789ab has a successful pay-in pay_0123456789ab of 25.00 EUR': async () => {
        await payerExists();
        const amount = { value: 2500, currency: 'EUR' };
        const res = await post(api, '/__test/payins', { id: 'pay_0123456789ab', payerId: 'usr_0123456789ab', amount });
        if (!res.ok) throw new Error(`seed failed: ${res.status}`);
      },
      'nobody is signed in': async () => void (signedIn = undefined),
      'usr_0123456789ab is signed in': async () => {
        await payerExists();
        signedIn = await asPayer(request, 'usr_0123456789ab');
      },
      'an admin is signed in': async () => void (signedIn = await asAdmin(request)),
      'an account ada@example.com exists': async () => {
        const res = await post(api, '/accounts', ADA, { 'Idempotency-Key': randomUUID() });
        if (![201, 409].includes(res.status)) throw new Error(`sign-up failed: ${res.status}`);
      },
      'Mangopay is available': async () => undefined,
      'no payer usr_000000000000 exists': async () => undefined,
      'a payer usr_0123456789ab exists': payerExists,
      'idempotency key 11111111-2222-3333-4444-555555555555 was used for another payer': async () => {
        const res = await post(
          api,
          '/users',
          { firstName: 'Other', lastName: 'Payer', email: 'other@example.com' },
          { 'Idempotency-Key': '11111111-2222-3333-4444-555555555555' },
        );
        if (res.status !== 201) throw new Error(`state setup failed: ${res.status}`);
      },
    },
  }).verifyProvider();
});
