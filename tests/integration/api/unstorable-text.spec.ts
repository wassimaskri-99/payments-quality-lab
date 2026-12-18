import { test, expect } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { resetWireMock, userCalls } from '@support/wiremock';

// PostgreSQL cannot store U+0000 nor half of a surrogate pair: refused before Mangopay is called, with every storage.
test.describe('POST /users — text that cannot be stored (api)', () => {
  test.beforeEach(resetWireMock);
  const valid = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' };

  for (const [what, changes] of [
    ['U+0000 in the first name', { firstName: 'A\0da' }],
    ['U+0000 in the last name', { lastName: 'Love\0lace' }],
    ['U+0000 in the email', { email: 'a\0da@example.com' }],
    ['a lone surrogate in the first name', { firstName: 'Ada\ud83d' }],
  ] as const) {
    test(`${what}: 400 VALIDATION_ERROR and no Mangopay call`, async ({ request }) => {
      const res = await request.post('/users', {
        headers: { 'Idempotency-Key': newKey() },
        data: { ...valid, ...changes },
      });
      expect(res.status()).toBe(400);
      const body = await res.json();
      expect(validateAgainst('Error', body)).toEqual([]);
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(await userCalls()).toHaveLength(0);
    });
  }

  test('an emoji (a complete surrogate pair) is accepted', async ({ request }) => {
    const res = await request.post('/users', {
      headers: { 'Idempotency-Key': newKey() },
      data: { ...valid, firstName: 'Ada 😀' },
    });
    expect([res.status(), (await res.json()).firstName]).toEqual([201, 'Ada 😀']);
  });
});
