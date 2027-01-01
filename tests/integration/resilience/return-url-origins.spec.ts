import { expect, test } from '@playwright/test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { aPayment } from '@support/payins';
import { signedInOn } from '@support/sessions';
import { payinCalls, resetWireMock, WIREMOCK } from '@support/wiremock';

// RETURN_URL_ORIGINS is read at start-up: an API of its own, on the shared WireMock (which counts the calls).
test.describe('POST /payins with RETURN_URL_ORIGINS', () => {
  let app: FastifyInstance;
  test.beforeEach(async () => {
    await resetWireMock();
    session = {};
    app = buildApp(
      loadConfig({
        PERSISTENCE: 'memory',
        LOG: 'off',
        TEST_HOOKS: '1',
        TEST_SESSIONS: '1', // for the session
        MANGOPAY_BASE_URL: WIREMOCK,
        RETURN_URL_ORIGINS: 'http://localhost:5173,https://shop.example.com',
      }),
    );
  });
  test.afterEach(() => app.close());

  let session: { cookie?: string };
  const post = (url: string, payload: object, key = newKey()) =>
    app.inject({ method: 'POST', url, headers: { 'idempotency-key': key, ...session }, payload });
  const newPayer = async () => {
    const payer = await post('/users', { firstName: 'Alex', lastName: 'Smith', email: 'alex.smith@example.com' });
    expect(payer.statusCode).toBe(201);
    const { id } = payer.json<{ id: string }>();
    session = await signedInOn(app, { role: 'user', payerId: id });
    return id;
  };

  for (const returnUrl of [
    'https://evil.com/retour',
    'https://shop.example.com.evil.com/retour',
    'https://shop.example.com@evil.com/retour',
    'https://shop.example.com./retour',
    'http://localhost:5174/paiements/retour',
  ]) {
    test(`${returnUrl}: 400 without the address, no Mangopay call, and the key can be used again`, async () => {
      const payment = aPayment(await newPayer());
      const key = newKey();
      const refused = await post('/payins', { ...payment, returnUrl }, key);
      expect(refused.statusCode).toBe(400);
      expect(validateAgainst('Error', refused.json())).toEqual([]);
      expect(refused.json()).toEqual({ code: 'VALIDATION_ERROR', message: 'returnUrl is not on an allowed origin' });
      expect(await payinCalls()).toHaveLength(0);

      expect((await post('/payins', payment, key)).statusCode).toBe(201);
      expect(await payinCalls()).toHaveLength(1);
    });
  }

  test('an allowed origin, written another way: 201, and Mangopay gets the address as it was sent', async () => {
    const returnUrl = 'https://SHOP.example.com:443/retour?panier=1';
    const res = await post('/payins', { ...aPayment(await newPayer()), returnUrl });
    expect([res.statusCode, res.json().returnUrl]).toEqual([201, returnUrl]);
    const [call] = await payinCalls();
    expect(JSON.parse(call!.body)).toMatchObject({ ReturnURL: returnUrl });
  });
});
