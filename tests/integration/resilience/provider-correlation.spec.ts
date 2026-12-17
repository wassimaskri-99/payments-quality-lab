import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { newKey } from '@support/keys';
import { resetWireMock, userCalls } from '@support/wiremock';

// The X-Request-Id of the API call is the one Mangopay receives (read in the WireMock request journal).
test.describe('X-Request-Id sent to Mangopay', () => {
  test.beforeEach(async () => resetWireMock());

  test('the payer creation call to Mangopay carries the X-Request-Id of the API request', async ({ request }) => {
    const id = randomUUID();
    const res = await request.post('/users', {
      headers: { 'Idempotency-Key': newKey(), 'X-Request-Id': id },
      data: { firstName: 'Ada', lastName: 'Lovelace', email: `ada+${randomUUID()}@example.com` },
    });
    expect(res.status()).toBe(201);
    const calls = await userCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers['X-Request-Id']).toBe(id);
  });
});
