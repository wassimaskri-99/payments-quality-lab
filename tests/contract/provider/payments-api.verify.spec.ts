import { test, expect } from '@playwright/test';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { Verifier } from '@pact-foundation/pact';

// PROVIDER side: replays every interaction of the contract against the real payments-api
// (running in mock mode) and fails if the API no longer gives the consumer what it relies on.
const PACT_FILE = path.resolve('pacts/checkout-client-payments-api.json');

const post = (api: string, p: string, body: object, headers: Record<string, string> = {}) =>
  fetch(`${api}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

test('payments-api honours the checkout-client contract', async ({ baseURL }) => {
  test.setTimeout(60_000);
  const api = baseURL!; // the API started by playwright.config.ts
  expect(existsSync(PACT_FILE), 'run the consumer contract tests first').toBe(true);

  await new Verifier({
    provider: 'payments-api',
    providerBaseUrl: api,
    pactUrls: [PACT_FILE],
    logLevel: 'warn',
    stateHandlers: {
      'Mangopay is available': async () => undefined,
      'no payer usr_000000000000 exists': async () => undefined,
      'a payer usr_0123456789ab exists': async () => {
        const res = await post(api, '/__test/users', {
          id: 'usr_0123456789ab',
          firstName: 'Wassim',
          lastName: 'Askri',
          email: 'wassim@example.com',
        });
        if (!res.ok) throw new Error(`seed failed: ${res.status}`);
      },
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
