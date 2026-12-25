import { test, expect } from '@playwright/test';
import path from 'node:path';
import { PactV3, MatchersV3 } from '@pact-foundation/pact';
import { PaymentsClient, type PaymentsApiError } from '@checkout-client/client';

// CONSUMER side of the user and admin spaces: accounts, session, lists, refunds, dashboard.
// The cookie is not written here: a browser sends it, no script can. The provider adds it from the state "… is signed in".
const { eachLike, email, integer, iso8601DateTimeWithMillis, regex, string } = MatchersV3;

const pact = new PactV3({
  consumer: 'checkout-client',
  provider: 'payments-api',
  dir: path.resolve('pacts'),
  logLevel: 'warn',
});

const USER_SIGNED_IN = 'usr_0123456789ab is signed in';
const ADMIN_SIGNED_IN = 'an admin is signed in';
const NOBODY = 'nobody is signed in';
const ACCOUNT = 'an account ada@example.com exists';
const PAYER = 'a payer usr_0123456789ab exists';
const PAID = 'usr_0123456789ab has a successful pay-in pay_0123456789ab of 25.00 EUR';

const KEYS = {
  signUp: '7a2d3b65-1e8f-4d2c-8c9f-2a3b4c5d6e7f',
  emailTaken: '8b3e4c76-2f90-4e3d-9da0-3b4c5d6e7f80',
  refund: '9c4f5d87-30a1-4f4e-aeb1-4c5d6e7f8091',
  refundTooMuch: 'ad506e98-41b2-405f-bfc2-5d6e7f8091a2',
};
const credentials = { email: 'ada@example.com', password: 'a sentence is easier' };
const jsonBody = { 'Content-Type': 'application/json' };
/** The provider keeps the keys: a request that is not the same needs its own. */
const withKey = (key: string) => ({ ...jsonBody, 'Idempotency-Key': regex('^[A-Za-z0-9_-]{16,64}$', key) });
const date = iso8601DateTimeWithMillis('2026-12-17T15:00:00.000Z');
const error = (code: string) => ({ code, message: string('explanation for humans') });
const currency = regex('^(EUR|USD|GBP)$', 'EUR');
const money = { value: integer(2500), currency };
const status = regex('^(CREATED|SUCCEEDED|FAILED)$', 'SUCCEEDED');

const user = {
  id: regex('^usr_[a-z0-9]{12}$', 'usr_0123456789ab'),
  firstName: string('Ada'),
  lastName: string('Lovelace'),
  email: email('ada@example.com'),
  createdAt: date,
};
const payin = {
  id: regex('^pay_[a-z0-9]{12}$', 'pay_0123456789ab'),
  payerId: regex('^usr_[a-z0-9]{12}$', 'usr_0123456789ab'),
  amount: money,
  status,
  redirectUrl: regex('^https?://.+', 'https://pay.example.com/1'),
  createdAt: date,
  updatedAt: date,
};
const failed = (call: Promise<unknown>) =>
  call.then(
    () => expect(undefined, 'an error was expected').toBeDefined(),
    (cause: unknown) => cause as PaymentsApiError,
  );

test.describe.configure({ mode: 'serial' });

test.describe('checkout-client -> payments-api, accounts and session (Pact consumer)', () => {
  test('signs up', async () => {
    // not Ada: other interactions need her account to exist already
    const account = {
      firstName: 'Grace',
      lastName: 'Hopper',
      email: 'grace@example.com',
      password: credentials.password,
    };
    pact
      .given('Mangopay is available')
      .uponReceiving('a request to create an account')
      .withRequest({ method: 'POST', path: '/accounts', headers: withKey(KEYS.signUp), body: account })
      .willRespondWith({ status: 201, body: user });
    await pact.executeTest(async server => {
      expect(await new PaymentsClient(server.url).createAccount(account, KEYS.signUp)).toMatchObject({
        lastName: 'Lovelace',
      });
    });
  });

  test('is told that an account already has this e-mail', async () => {
    const account = { firstName: 'Ada', lastName: 'Lovelace', ...credentials };
    pact
      .given(ACCOUNT)
      .uponReceiving('a request to create an account with an e-mail already used')
      .withRequest({ method: 'POST', path: '/accounts', headers: withKey(KEYS.emailTaken), body: account })
      .willRespondWith({ status: 409, body: error('EMAIL_ALREADY_USED') });
    await pact.executeTest(async server => {
      const cause = await failed(new PaymentsClient(server.url).createAccount(account, KEYS.emailTaken));
      expect(cause).toMatchObject({ status: 409, code: 'EMAIL_ALREADY_USED' });
    });
  });

  test('signs in', async () => {
    pact
      .given(ACCOUNT)
      .uponReceiving('a request to sign in')
      .withRequest({ method: 'POST', path: '/session', headers: jsonBody, body: credentials })
      .willRespondWith({
        status: 200,
        headers: { 'Set-Cookie': regex('^session=.+', 'session=opaque; HttpOnly; Path=/; SameSite=Lax') },
        body: {
          accountId: regex('^acc_[a-z0-9]{12}$', 'acc_0123456789ab'),
          role: 'user',
          email: 'ada@example.com',
          payerId: user.id,
          expiresAt: date,
        },
      });
    await pact.executeTest(async server => {
      expect(await new PaymentsClient(server.url).signIn(credentials)).toMatchObject({ role: 'user' });
    });
  });

  test('is refused with a wrong password', async () => {
    const wrong = { ...credentials, password: 'not this sentence' };
    pact
      .given(ACCOUNT)
      .uponReceiving('a request to sign in with a wrong password')
      .withRequest({ method: 'POST', path: '/session', headers: jsonBody, body: wrong })
      .willRespondWith({ status: 401, body: error('INVALID_CREDENTIALS') });
    await pact.executeTest(async server => {
      const cause = await failed(new PaymentsClient(server.url).signIn(wrong));
      expect(cause).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    });
  });

  test('knows who is signed in', async () => {
    pact
      .given(USER_SIGNED_IN)
      .uponReceiving('a request for the session of a user')
      .withRequest({ method: 'GET', path: '/session' })
      .willRespondWith({ status: 200, body: { role: 'user', payerId: 'usr_0123456789ab', expiresAt: date } });
    await pact.executeTest(async server => {
      expect(await new PaymentsClient(server.url).readSession()).toMatchObject({ payerId: 'usr_0123456789ab' });
    });
  });

  test('knows that nobody is signed in', async () => {
    pact
      .given(NOBODY)
      .uponReceiving('a request for a session that does not exist')
      .withRequest({ method: 'GET', path: '/session' })
      .willRespondWith({ status: 401, body: error('UNAUTHENTICATED') });
    await pact.executeTest(async server => {
      const cause = await failed(new PaymentsClient(server.url).readSession());
      expect(cause).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    });
  });

  // The person of these states has no password that anybody knows: only the refusal can be verified here, the change itself is in
  // tests/integration/api/session.spec.ts.
  test('is told that the current password is wrong', async () => {
    const input = { currentPassword: 'not this sentence', newPassword: 'another sentence to remember' };
    pact
      .given(USER_SIGNED_IN)
      .uponReceiving('a request to change the password with a wrong current one')
      .withRequest({ method: 'PUT', path: '/account/password', headers: jsonBody, body: input })
      .willRespondWith({ status: 401, body: error('INVALID_CREDENTIALS') });
    await pact.executeTest(async server => {
      const cause = await failed(new PaymentsClient(server.url).changePassword(input));
      expect(cause).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    });
  });

  test('signs out', async () => {
    pact
      .given(USER_SIGNED_IN)
      .uponReceiving('a request to sign out')
      .withRequest({ method: 'DELETE', path: '/session' })
      .willRespondWith({ status: 204 });
    await pact.executeTest(async server => {
      await expect(new PaymentsClient(server.url).signOut()).resolves.toBeUndefined();
    });
  });
});

test.describe('checkout-client -> payments-api, lists, refunds and dashboard (Pact consumer)', () => {
  test('reads the payments of the person that have succeeded', async () => {
    pact
      .given(PAID)
      .given(USER_SIGNED_IN)
      .uponReceiving('a request for the pay-ins of the person that have succeeded')
      .withRequest({ method: 'GET', path: '/payins', query: { status: 'SUCCEEDED' } })
      .willRespondWith({ status: 200, body: { items: eachLike(payin) } });
    await pact.executeTest(async server => {
      const page = await new PaymentsClient(server.url).listPayins({ status: 'SUCCEEDED' });
      expect(page.items[0]).toMatchObject({ status: 'SUCCEEDED' });
    });
  });

  test('reads the history of the person', async () => {
    pact
      .given(PAID)
      .given(USER_SIGNED_IN)
      .uponReceiving('a request for the pay-ins of the person')
      .withRequest({ method: 'GET', path: '/payins' })
      .willRespondWith({ status: 200, body: { items: eachLike(payin) } });
    await pact.executeTest(async server => {
      expect((await new PaymentsClient(server.url).listPayins()).items).toHaveLength(1);
    });
  });

  test('an admin reads the pay-ins that match filters', async () => {
    const query = { status: 'SUCCEEDED', minAmount: '2500', payerId: 'usr_0123456789ab' };
    pact
      .given(PAID)
      .given(ADMIN_SIGNED_IN)
      .uponReceiving('a request of an admin for filtered pay-ins')
      .withRequest({ method: 'GET', path: '/admin/payins', query })
      .willRespondWith({ status: 200, body: { items: eachLike({ payin, payer: user }) } });
    await pact.executeTest(async server => {
      const { items } = await new PaymentsClient(server.url).adminListPayins(query);
      expect(items[0]?.payer.firstName).toBe('Ada');
    });
  });

  test('a user is refused in the admin space', async () => {
    pact
      .given(USER_SIGNED_IN)
      .uponReceiving('a request of a user for the pay-ins of everybody')
      .withRequest({ method: 'GET', path: '/admin/payins' })
      .willRespondWith({ status: 403, body: error('FORBIDDEN') });
    await pact.executeTest(async server => {
      const cause = await failed(new PaymentsClient(server.url).adminListPayins());
      expect(cause).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    });
  });

  test('an admin reads one pay-in with its payer and its refunds', async () => {
    pact
      .given(PAID)
      .given(ADMIN_SIGNED_IN)
      .uponReceiving('a request of an admin for one pay-in')
      .withRequest({ method: 'GET', path: '/admin/payins/pay_0123456789ab' })
      .willRespondWith({ status: 200, body: { payin, payer: user, refunds: [] } });
    await pact.executeTest(async server => {
      expect((await new PaymentsClient(server.url).adminReadPayin('pay_0123456789ab')).refunds).toEqual([]);
    });
  });

  test('an admin refunds a part of a pay-in', async () => {
    const amount = { value: 1000, currency: 'EUR' as const };
    pact
      .given(PAID)
      .given(ADMIN_SIGNED_IN)
      .uponReceiving('a request to refund 10.00 EUR')
      .withRequest({
        method: 'POST',
        path: '/admin/payins/pay_0123456789ab/refunds',
        headers: withKey(KEYS.refund),
        body: { amount },
      })
      .willRespondWith({
        status: 201,
        body: {
          id: regex('^ref_[a-z0-9]{12}$', 'ref_0123456789ab'),
          payinId: 'pay_0123456789ab',
          amount,
          status,
          requestedBy: {
            accountId: regex('^acc_[a-z0-9]{12}$', 'acc_0123456789ab'),
            email: email('admin@example.com'),
          },
          createdAt: date,
          updatedAt: date,
        },
      });
    await pact.executeTest(async server => {
      const refund = await new PaymentsClient(server.url).createRefund('pay_0123456789ab', amount, KEYS.refund);
      expect(refund.amount).toEqual(amount);
    });
  });

  test('an admin asks for more than what is left', async () => {
    const amount = { value: 2501, currency: 'EUR' as const };
    pact
      .given(PAID)
      .given(ADMIN_SIGNED_IN)
      .uponReceiving('a request to refund more than the pay-in')
      .withRequest({
        method: 'POST',
        path: '/admin/payins/pay_0123456789ab/refunds',
        headers: withKey(KEYS.refundTooMuch),
        body: { amount },
      })
      .willRespondWith({ status: 422, body: error('REFUND_EXCEEDS_PAYIN') });
    await pact.executeTest(async server => {
      const cause = await failed(
        new PaymentsClient(server.url).createRefund('pay_0123456789ab', amount, KEYS.refundTooMuch),
      );
      expect(cause).toMatchObject({ status: 422, code: 'REFUND_EXCEEDS_PAYIN' });
    });
  });

  test('an admin reads the payers', async () => {
    pact
      .given(PAYER)
      .given(ADMIN_SIGNED_IN)
      .uponReceiving('a request of an admin for the payers')
      .withRequest({ method: 'GET', path: '/admin/payers' })
      .willRespondWith({ status: 200, body: { items: eachLike(user) } });
    await pact.executeTest(async server => {
      expect((await new PaymentsClient(server.url).adminListPayers()).items[0]?.lastName).toBe('Lovelace');
    });
  });

  test('an admin reads the dashboard', async () => {
    const total = { count: integer(1), value: integer(2500) };
    const waiting = { count: integer(0), abandoned: integer(0) };
    pact
      .given(PAID)
      .given(ADMIN_SIGNED_IN)
      .uponReceiving('a request for the dashboard')
      .withRequest({ method: 'GET', path: '/admin/dashboard' })
      .willRespondWith({
        status: 200,
        body: {
          from: date,
          to: date,
          totals: eachLike({ currency, created: total, succeeded: total, failed: total, refunded: total }),
          payinsWithoutResult: waiting,
          refundsWithoutResult: waiting,
        },
      });
    await pact.executeTest(async server => {
      const dashboard = await new PaymentsClient(server.url).adminDashboard();
      expect(dashboard.totals[0]?.succeeded).toEqual({ count: 1, value: 2500 });
    });
  });
});
