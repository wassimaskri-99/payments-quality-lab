import { test, expect } from '@playwright/test';
import path from 'node:path';
import { PactV3, MatchersV3 } from '@pact-foundation/pact';
import { PaymentsClient, PaymentsApiError, type CreateUserInput } from '@checkout-client/client';

// CONSUMER side: checkout-client says what it sends and the minimum it needs back.
// Running these tests writes pacts/checkout-client-payments-api.json (the contract).
const { like, regex, email, iso8601DateTimeWithMillis, string } = MatchersV3;

const pact = new PactV3({
  consumer: 'checkout-client',
  provider: 'payments-api',
  dir: path.resolve('pacts'),
  logLevel: 'warn',
});

const KEY_FORMAT = '^[A-Za-z0-9_-]{16,64}$';
const userBody = {
  id: regex('^usr_[a-z0-9]{12}$', 'usr_0123456789ab'),
  firstName: string('Wassim'),
  lastName: string('Askri'),
  email: email('wassim@example.com'),
  providerUserId: string('user_m_01JMOCK0000000000000000001'),
  createdAt: iso8601DateTimeWithMillis('2026-12-17T14:00:00.000Z'),
};
const errorBody = (code: string) => ({ code, message: string('explanation for humans') });

test.describe.configure({ mode: 'serial' });

test.describe('checkout-client -> payments-api (Pact consumer)', () => {
  test('creates a payer', async () => {
    pact
      .given('Mangopay is available')
      .uponReceiving('a request to create a payer')
      .withRequest({
        method: 'POST',
        path: '/users',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': regex(KEY_FORMAT, '6f1c2a54-0d7e-4c1b-9b8e-1f2a3b4c5d6e'),
        },
        body: { firstName: 'Wassim', lastName: 'Askri', email: 'wassim@example.com' },
      })
      .willRespondWith({
        status: 201,
        headers: { 'Content-Type': regex('application/json.*', 'application/json') },
        body: userBody,
      });

    await pact.executeTest(async server => {
      const client = new PaymentsClient(server.url);
      const user = await client.createUser(
        { firstName: 'Wassim', lastName: 'Askri', email: 'wassim@example.com' },
        '6f1c2a54-0d7e-4c1b-9b8e-1f2a3b4c5d6e',
      );
      expect(user.id).toMatch(/^usr_/);
      expect(user.providerUserId).toBeTruthy();
    });
  });

  test('gets an invalid-request error it can show to the user', async () => {
    pact
      .uponReceiving('a request to create a payer without email')
      .withRequest({
        method: 'POST',
        path: '/users',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': regex(KEY_FORMAT, '0b9d8c7e-6f5a-4b3c-9d2e-1f0a9b8c7d6e'),
        },
        body: { firstName: 'Wassim', lastName: 'Askri' },
      })
      .willRespondWith({ status: 400, body: errorBody('VALIDATION_ERROR') });

    await pact.executeTest(async server => {
      const client = new PaymentsClient(server.url);
      const err = await client
        .createUser(
          { firstName: 'Wassim', lastName: 'Askri' } as unknown as CreateUserInput,
          '0b9d8c7e-6f5a-4b3c-9d2e-1f0a9b8c7d6e',
        )
        .catch(e => e);
      expect(err).toBeInstanceOf(PaymentsApiError);
      expect(err.status).toBe(400);
      expect(err.code).toBe('VALIDATION_ERROR');
    });
  });

  test('is told when an idempotency key was reused for another payer', async () => {
    pact
      .given('idempotency key 11111111-2222-3333-4444-555555555555 was used for another payer')
      .uponReceiving('a create request reusing that key with a different body')
      .withRequest({
        method: 'POST',
        path: '/users',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': '11111111-2222-3333-4444-555555555555' },
        body: { firstName: 'Wassim', lastName: 'Askri', email: 'wassim@example.com' },
      })
      .willRespondWith({ status: 422, body: errorBody('IDEMPOTENCY_KEY_REUSED') });

    await pact.executeTest(async server => {
      const err = await new PaymentsClient(server.url)
        .createUser(
          { firstName: 'Wassim', lastName: 'Askri', email: 'wassim@example.com' },
          '11111111-2222-3333-4444-555555555555',
        )
        .catch(e => e);
      expect(err.status).toBe(422);
      expect(err.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });
  });

  test('reads an existing payer', async () => {
    pact
      .given('a payer usr_0123456789ab exists')
      .given('usr_0123456789ab is signed in')
      .uponReceiving('a request for payer usr_0123456789ab')
      .withRequest({ method: 'GET', path: '/users/usr_0123456789ab' })
      .willRespondWith({ status: 200, body: { ...userBody, id: 'usr_0123456789ab' } });

    await pact.executeTest(async server => {
      const user = await new PaymentsClient(server.url).getUser('usr_0123456789ab');
      expect(user.id).toBe('usr_0123456789ab');
    });
  });

  test('starts a card payment and gets the page to go to', async () => {
    const payment = {
      payerId: 'usr_0123456789ab',
      amount: { value: 2500, currency: 'EUR' as const },
      returnUrl: 'http://localhost:5173/paiements/retour',
    };
    pact
      .given('a payer usr_0123456789ab exists')
      .given('usr_0123456789ab is signed in')
      .uponReceiving('a request to start a card payment')
      .withRequest({
        method: 'POST',
        path: '/payins',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': regex(KEY_FORMAT, '7a2d3b65-1e8f-4d2c-8c9f-2a3b4c5d6e7f'),
        },
        body: payment,
      })
      .willRespondWith({
        status: 201,
        body: {
          ...payment,
          id: regex('^pay_[a-z0-9]{12}$', 'pay_0123456789ab'),
          status: 'CREATED',
          redirectUrl: regex('^https?://.+', 'https://pay.example.com/1'),
        },
      });

    await pact.executeTest(async server => {
      const payin = await new PaymentsClient(server.url).createPayin(payment, '7a2d3b65-1e8f-4d2c-8c9f-2a3b4c5d6e7f');
      expect(payin).toMatchObject({ status: 'CREATED', redirectUrl: 'https://pay.example.com/1' });
    });
  });

  test('gets 404 for an unknown pay-in', async () => {
    pact
      .given('usr_0123456789ab is signed in')
      .uponReceiving('a request for an unknown pay-in')
      .withRequest({ method: 'GET', path: '/payins/pay_000000000000' })
      .willRespondWith({ status: 404, body: errorBody('NOT_FOUND') });

    await pact.executeTest(async server => {
      const err = await new PaymentsClient(server.url).getPayin('pay_000000000000').catch(e => e);
      expect(err.code).toBe('NOT_FOUND');
    });
  });

  test('gets 404 for an unknown payer', async () => {
    pact
      .given('no payer usr_000000000000 exists')
      .given('usr_0123456789ab is signed in')
      .uponReceiving('a request for an unknown payer')
      .withRequest({ method: 'GET', path: '/users/usr_000000000000' })
      .willRespondWith({ status: 404, body: errorBody('NOT_FOUND') });

    await pact.executeTest(async server => {
      const err = await new PaymentsClient(server.url).getUser('usr_000000000000').catch(e => e);
      expect(err.status).toBe(404);
      expect(err.code).toBe('NOT_FOUND');
    });
  });
});

// keep `like` imported for readers extending the contract
void like;
