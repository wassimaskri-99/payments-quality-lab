import { request as httpRequest, type IncomingMessage } from 'node:http';
import { text } from 'node:stream/consumers';
import { test, expect } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';

// A body the API cannot even read is a client error (400 VALIDATION_ERROR), never a 500:
// a 500 would page the on-call for a caller's mistake and hide real server failures.
test.describe('POST /users — unreadable body (api)', () => {
  const cases = [
    { label: 'malformed JSON', contentType: 'application/json', body: '{"firstName": "A",' },
    { label: 'an empty JSON body', contentType: 'application/json', body: '' },
    {
      label: 'a form-encoded body (unsupported Content-Type)',
      contentType: 'application/x-www-form-urlencoded',
      body: 'a=1',
    },
    { label: 'an XML body (unsupported Content-Type)', contentType: 'application/xml', body: '<user/>' },
  ] as const;

  for (const { label, contentType, body } of cases) {
    test(`rejects ${label} with 400 VALIDATION_ERROR`, async ({ request }) => {
      const res = await request.post('/users', {
        headers: { 'Idempotency-Key': newKey(), 'Content-Type': contentType },
        // a Buffer is sent byte for byte (a string would be JSON-encoded by Playwright, hiding the bug)
        data: Buffer.from(body),
      });

      expect(res.status()).toBe(400);
      const error = await res.json();
      expect(validateAgainst('Error', error)).toEqual([]);
      expect(error.code).toBe('VALIDATION_ERROR');
      expect(res.headers()['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    });
  }

  // Over Fastify's 1 MiB limit: refused on the Content-Length alone, and the connection is closed. Only the headers
  // are sent: a client still writing its body at that moment may get ECONNRESET before it reads the answer.
  test('rejects a body too large with 400 VALIDATION_ERROR', async ({ baseURL }) => {
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = httpRequest(`${baseURL}/users`, {
        method: 'POST',
        headers: { 'Idempotency-Key': newKey(), 'Content-Type': 'application/json', 'Content-Length': 1_100_000 },
      });
      req.on('response', resolve).on('error', reject);
      req.flushHeaders();
    });
    const error = JSON.parse(await text(res));
    res.destroy();

    expect(res.statusCode).toBe(400);
    expect(validateAgainst('Error', error)).toEqual([]);
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
