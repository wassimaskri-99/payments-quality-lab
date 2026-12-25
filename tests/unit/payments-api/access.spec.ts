import Fastify from 'fastify';
import { expect, test } from '@playwright/test';
import { registerAccess } from '@payments-api/interface/http/access';
import { validateAgainst } from '@support/contract';
import { aHash } from '@support/suites/account-repository.suite';
import { appWithCapturedLogs } from './captured-logs';

const ADMIN = 'root@example.com';
/** The real app in memory, with one user and one admin session. */
async function started(env: Record<string, string> = {}) {
  const { app, lines } = appWithCapturedLogs({ TEST_HOOKS: '1', TEST_SESSIONS: '1', ...env });
  const session = async (payload: object) => {
    const res = await app.inject({ method: 'POST', url: '/__test/sessions', payload });
    expect(res.statusCode, res.body).toBe(201);
    const [cookie = ''] = String(res.headers['set-cookie']).split(';');
    return { cookie, ...res.json<{ accountId: string }>() };
  };
  const payer = { id: 'usr_0123456789ab', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' };
  await app.inject({ method: 'POST', url: '/__test/users', payload: payer });
  const user = await session({ role: 'user', payerId: payer.id });
  return { app, lines, session, user };
}
const codeOf = (res: { statusCode: number; json: () => { code?: string } }) => [res.statusCode, res.json().code];

test.describe('Access to the routes (unit, real app in memory)', () => {
  test('a route that does not say who can use it prevents the start', () => {
    const app = Fastify();
    registerAccess(app, { execute: () => Promise.reject(new Error('not called')) });
    expect(() => app.get('/forgotten', () => 'open to everybody')).toThrow(
      'GET /forgotten does not declare its access',
    );
    expect(() => app.get('/open', { config: { access: 'public' } }, () => 'ok')).not.toThrow();
  });

  test('GET /session: 401 without a cookie, with an invented, an unreadable or an empty one; HEAD too', async () => {
    const { app, user } = await started();
    const invented = `session=${'A'.repeat(43)}`;
    for (const cookie of [
      undefined,
      invented,
      'session=',
      'session=x',
      'other=1',
      `x${user.cookie}`,
      `${user.cookie}A`,
    ]) {
      const res = await app.inject({ url: '/session', headers: cookie === undefined ? {} : { cookie } });
      expect(codeOf(res), cookie).toEqual([401, 'UNAUTHENTICATED']);
      expect(validateAgainst('Error', res.json())).toEqual([]);
    }
    expect((await app.inject({ method: 'HEAD', url: '/session' })).statusCode).toBe(401);
    const res = await app.inject({ url: '/session', headers: { cookie: `a=1; ${user.cookie}; b="2"` } });
    expect(res.statusCode).toBe(200);
    expect(validateAgainst('Session', res.json())).toEqual([]);
    await app.close();
  });

  for (const [site, allowed] of [
    ['same-origin', true],
    ['none', true],
    [undefined, true],
    ['same-site', false],
    ['cross-site', false],
    ['', false],
  ] as const) {
    test(`Sec-Fetch-Site ${JSON.stringify(site)}: ${allowed ? 'accepted' : '403 for every POST and DELETE'}`, async () => {
      const { app, user } = await started();
      const headers = { cookie: user.cookie, ...(site === undefined ? {} : { 'sec-fetch-site': site }) };
      for (const [method, url, status] of [
        ['POST', '/session', 400],
        ['POST', '/accounts', 400],
        ['POST', '/users', 400],
        ['POST', '/payins', 400],
        ['DELETE', '/session', 204],
      ] as const) {
        const res = await app.inject({ method, url, headers, ...(method === 'POST' ? { payload: {} } : {}) });
        if (allowed) expect(res.statusCode, url).toBe(status);
        else expect(codeOf(res), url).toEqual([403, 'FORBIDDEN']);
      }
      // nothing changes with a GET: the way back from Mangopay is one, from another site
      const read = await app.inject({ url: '/session', headers });
      expect(read.statusCode).toBe(allowed ? 401 : 200); // signed out above, or not
      await app.close();
    });
  }

  test('every answer carries Cache-Control: no-store', async () => {
    const { app, user } = await started();
    for (const [url, status] of [
      ['/health', 200],
      ['/session', 200],
      ['/nowhere', 404],
      ['/users/%zz', 400],
      ['/hooks/mangopay', 400],
    ] as const) {
      const res = await app.inject({ url, headers: { cookie: user.cookie } });
      expect([res.statusCode, res.headers['cache-control']], url).toEqual([status, 'no-store']);
    }
    await app.close();
  });

  test('the account is in the line that ends each of its requests; no e-mail, token or cookie anywhere', async () => {
    const { app, lines, user } = await started();
    await app.inject({ url: '/session', headers: { cookie: user.cookie } });
    await app.inject('/session');
    await app.close();
    const ended = lines.filter(l => l['msg'] === 'request completed').slice(-2);
    expect(ended[0]).toMatchObject({ accountId: user.accountId, res: { statusCode: 200 } });
    expect(ended[1]).not.toHaveProperty('accountId');
    const everything = JSON.stringify(lines);
    expect(everything).not.toContain(user.cookie.slice('session='.length));
    expect(everything).not.toMatch(/@example\.com|scrypt/);
  });
});

test.describe('The session cookie (unit, real app in memory)', () => {
  test('HttpOnly, Path=/, SameSite=Lax, Secure; removed by the sign-out', async () => {
    const { app, user } = await started();
    const opened = await app.inject({ method: 'POST', url: '/__test/sessions', payload: { role: 'admin' } });
    expect(opened.headers['set-cookie']).toMatch(
      /^session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Secure$/,
    );
    const closed = await app.inject({ method: 'DELETE', url: '/session', headers: { cookie: user.cookie } });
    expect([closed.statusCode, closed.body]).toEqual([204, '']);
    expect(closed.headers['set-cookie']).toBe('session=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0');
    expect((await app.inject({ url: '/session', headers: { cookie: user.cookie } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: '/session' })).statusCode).toBe(204);
    await app.close();
  });

  test('SESSION_COOKIE_SECURE=0: without Secure, for http on this machine', async () => {
    const { app } = await started({ SESSION_COOKIE_SECURE: '0' });
    const opened = await app.inject({ method: 'POST', url: '/__test/sessions', payload: { role: 'admin' } });
    expect(opened.headers['set-cookie']).toMatch(/; SameSite=Lax$/);
    await app.close();
  });
});

test.describe('ADMIN_ACCOUNTS (unit, real app in memory)', () => {
  const warnings = (lines: Record<string, unknown>[]) => lines.filter(l => Number(l['level']) >= 40);

  test('none: a warning at start-up; one: no warning, and its e-mail is not in the logs', async () => {
    const none = appWithCapturedLogs();
    await none.app.ready();
    await none.app.close();
    expect(warnings(none.lines).map(l => l['msg'])).toEqual([
      'no admin in ADMIN_ACCOUNTS: nobody can open the admin space',
    ]);
    const one = appWithCapturedLogs({ ADMIN_ACCOUNTS: `${ADMIN}=${aHash()}` });
    await one.app.ready();
    await one.app.close();
    expect(warnings(one.lines)).toEqual([]);
    expect(JSON.stringify(one.lines)).not.toMatch(/root|scrypt/);
  });
});
