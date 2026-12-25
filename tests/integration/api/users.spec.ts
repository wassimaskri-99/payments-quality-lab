import { test, expect } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { asAdmin, asPayer } from '@support/sessions';
import { resetWireMock } from '@support/wiremock';

test.describe('Users API — contract checks', () => {
  test.beforeEach(async () => {
    if (!process.env.TARGET_URL && (process.env.PROVIDER_MODE ?? 'mock') === 'mock') await resetWireMock();
  });

  test('health answers and matches the contract', async ({ request }) => {
    const res = await request.get('/health');
    expect(res.status()).toBe(200);
    expect(validateAgainst('Health', await res.json())).toEqual([]);
  });

  test('POST /users creates a user that matches the User schema', { tag: '@test-session' }, async ({ request }) => {
    const res = await request.post('/users', {
      headers: { 'Idempotency-Key': newKey() },
      data: { firstName: 'Wassim', lastName: 'Askri', email: 'wassim@example.com' },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(validateAgainst('User', body)).toEqual([]);
    expect(body.providerUserId).toBeTruthy();

    const again = await request.get(`/users/${body.id}`, await asPayer(request, body.id));
    expect(again.status()).toBe(200);
    expect(await again.json()).toEqual(body);
  });

  for (const [label, data] of [
    ['missing email', { firstName: 'A', lastName: 'B' }],
    ['invalid email', { firstName: 'A', lastName: 'B', email: 'not-an-email' }],
    ['a number as first name', { firstName: 42, lastName: 'B', email: 'a@b.co' }],
    ['empty first name', { firstName: '', lastName: 'B', email: 'a@b.co' }],
    ['unknown field', { firstName: 'A', lastName: 'B', email: 'a@b.co', iban: 'FR76...' }],
  ] as const) {
    test(`POST /users rejects ${label} with a 400 that matches the Error schema`, async ({ request }) => {
      const res = await request.post('/users', { headers: { 'Idempotency-Key': newKey() }, data });
      expect(res.status()).toBe(400);
      expect(validateAgainst('Error', await res.json())).toEqual([]);
    });
  }

  test('a name of 100 characters outside the basic plane is accepted, as the contract says (maxLength: 100)', async ({
    request,
  }) => {
    const data = { firstName: '\u{20BB7}'.repeat(100), lastName: 'B', email: 'a@example.com' };
    const res = await request.post('/users', { headers: { 'Idempotency-Key': newKey() }, data });
    expect(res.status(), await res.text()).toBe(201);
  });

  test('a name of 101 characters outside the basic plane is refused, before Mangopay', async ({ request }) => {
    const data = { firstName: '\u{20BB7}'.repeat(101), lastName: 'B', email: 'a@example.com' };
    const res = await request.post('/users', { headers: { 'Idempotency-Key': newKey() }, data });
    expect([res.status(), (await res.json()).code]).toEqual([400, 'VALIDATION_ERROR']);
  });

  test('GET unknown user returns 404 Error', { tag: '@test-session' }, async ({ request }) => {
    const res = await request.get('/users/usr_000000000000', await asAdmin(request));
    expect(res.status()).toBe(404);
    expect(validateAgainst('Error', await res.json())).toEqual([]);
  });

  test('the schema validator itself catches a broken payload', () => {
    // Guard: proves the contract check is not a no-op.
    const errors = validateAgainst('User', { id: 'bad', firstName: 'x' });
    expect(errors.length).toBeGreaterThan(0);
  });
});
