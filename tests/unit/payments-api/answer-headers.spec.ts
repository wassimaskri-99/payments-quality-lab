import { expect, test } from '@playwright/test';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { rawConnection } from '@support/unfinished-request';

const ON_EVERY_ANSWER = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};
const BEHIND_HTTPS = { BEHIND_HTTPS: '1', TRUSTED_PROXIES: '10.0.0.0/8' };
const anApp = (env: Record<string, string> = {}) => buildApp(loadConfig({ LOG: 'off', ...env }));

const ANSWERS = [
  ['a success', 'GET', '/health', 200],
  ['an invalid request', 'POST', '/users', 400],
  ['a request without a session', 'GET', '/session', 401],
  ['an unknown address', 'GET', '/nowhere', 404],
  ['an answer without a body', 'DELETE', '/session', 204],
  ['an address that the router cannot decode', 'GET', '/users/%zz', 400],
] as const;

test.describe('Headers of every answer (unit, real app in memory)', () => {
  for (const [what, method, url, status] of ANSWERS) {
    test(`${what}: ${status} with the security headers, without Strict-Transport-Security`, async () => {
      const app = anApp();
      const res = await app.inject({ method, url, ...(method === 'POST' ? { payload: {} } : {}) });
      expect(res.statusCode).toBe(status);
      expect(res.headers).toMatchObject(ON_EVERY_ANSWER);
      expect(res.headers).not.toHaveProperty('strict-transport-security');
      await app.close();
    });

    test(`${what}, behind HTTPS: Strict-Transport-Security too`, async () => {
      const app = anApp(BEHIND_HTTPS);
      const res = await app.inject({ method, url, ...(method === 'POST' ? { payload: {} } : {}) });
      expect(res.headers).toMatchObject({ ...ON_EVERY_ANSWER, 'strict-transport-security': 'max-age=31536000' });
      await app.close();
    });
  }

  test('bytes that are not HTTP: the same headers, written by hand', async () => {
    const app = anApp(BEHIND_HTTPS);
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const { answer } = await rawConnection(url, 'not http\r\n\r\n');
    const { status, headers } = await answer();
    expect(status).toBe(400);
    for (const [name, value] of Object.entries(ON_EVERY_ANSWER))
      expect(headers.toLowerCase()).toContain(`\r\n${name}: ${value}`);
    expect(headers).toContain('Strict-Transport-Security: max-age=31536000');
    await app.close();
  });
});
