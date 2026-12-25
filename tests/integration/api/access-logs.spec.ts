import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { newKey } from '@support/keys';
import { aPayment } from '@support/payins';
import { type ScriptedAnswer, startScriptedMangopay } from '@support/scripted-mangopay';
import { cookieFrom, signedInOn } from '@support/sessions';
import { appWithCapturedLogs } from '../../unit/payments-api/captured-logs';

const json = (body: object): ScriptedAnswer => ({ body: JSON.stringify(body) });
const PERSON = { firstName: 'Zéphyrine', lastName: 'Quatrebarbes' };

/** The real app with its logs, and a Mangopay that gives these answers in turn. */
async function started(answers: ScriptedAnswer[]) {
  const mangopay = await startScriptedMangopay(answers);
  const { app, lines } = appWithCapturedLogs({
    TEST_HOOKS: '1',
    TEST_SESSIONS: '1',
    MANGOPAY_BASE_URL: mangopay.url,
    PROVIDER_MAX_ATTEMPTS: '1',
  });
  const person = {
    ...PERSON,
    email: `zephyrine.${randomUUID()}@example.com`,
    password: randomBytes(24).toString('hex'),
  };
  const post = (url: string, payload: object | string, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url,
      payload,
      headers: { 'content-type': 'application/json', 'idempotency-key': newKey(), ...headers },
    });
  const close = async () => {
    await app.close();
    await mangopay.stop();
    return JSON.stringify(lines);
  };
  return { app, person, post, close };
}
const sha256 = (text: string, encoding: 'hex' | 'base64url') => createHash('sha256').update(text).digest(encoding);

test.describe('What an attack leaves in the logs', () => {
  test('a whole visit, with its accidents: no name, e-mail, password, token, nor a hash of them', async () => {
    const payin = { Id: 'payin_m_1', RedirectURL: 'http://127.0.0.1/pay' };
    const { app, person, post, close } = await started([json({ Id: 'user_m_1' }), json(payin)]);
    const { email, password } = person;
    const key = { 'idempotency-key': newKey() };
    const [signedUp, wrongPassword] = [await post('/accounts', person, key), randomBytes(24).toString('hex')];
    expect(signedUp.statusCode).toBe(201);
    const payerId = signedUp.json<{ id: string }>().id;
    const signedIn = await post('/session', { email, password });
    const cookie = cookieFrom(signedIn.headers['set-cookie']);
    const token = cookie.slice('session='.length);
    const { cookie: admin } = await signedInOn(app, { role: 'admin' });

    const get = async (url: string, headers: Record<string, string>) => (await app.inject({ url, headers })).statusCode;
    const statuses = [
      (await post('/accounts', person)).statusCode,
      (await post('/accounts', { ...person, password: wrongPassword }, key)).statusCode,
      (await post('/session', { email, password: wrongPassword })).statusCode,
      (await post('/session', { email, password }, { 'sec-fetch-site': 'cross-site' })).statusCode,
      (await post('/payins', aPayment(payerId), { cookie })).statusCode,
      await get(`/users/${payerId}`, { cookie }),
      await get('/admin/payers', { cookie }),
      await get('/admin/payers', { cookie: admin }),
      await get(`/admin/payins?payerId=${payerId}`, { cookie: admin }),
      await get(`/session?token=${token}&email=${email}`, {}),
      await get(`/users/${email}`, { cookie }),
      await get(`/${token}/${password}`, { cookie }),
      (await app.inject({ method: 'DELETE', url: '/session', headers: { cookie } })).statusCode,
    ];
    expect(statuses).toEqual([409, 422, 401, 403, 201, 200, 403, 200, 200, 401, 404, 404, 204]);

    const logs = await close();
    expect(logs).toContain('request completed');
    for (const secret of [email, person.firstName, person.lastName, password, wrongPassword, token]) {
      expect(logs.includes(secret)).toBe(false);
      for (const encoding of ['hex', 'base64url'] as const) {
        expect(logs.includes(sha256(secret, encoding))).toBe(false);
      }
    }
    expect(logs).not.toMatch(/scrypt|session=/);
  });

  for (const [what, broken] of [
    ['cut before the end', (body: string) => body.slice(0, -1)],
    ['with a comma too many', (body: string) => body.replace(/}$/, ',}')],
    ['with a quote missing', (body: string) => body.replace('"password":"', '"password":')],
  ] as const) {
    test(`a form ${what}: the password it holds is neither answered nor logged`, async () => {
      const { person, post, close } = await started([]);
      const { email, password } = person;
      const bodies = { '/accounts': person, '/session': { password, email } };
      const answers = [];
      for (const [url, body] of Object.entries(bodies)) {
        const res = await post(url, broken(JSON.stringify(body)));
        expect(res.statusCode, url).toBe(400);
        answers.push(res.body);
      }
      const written = answers.join('') + (await close());
      for (const secret of [password, password.slice(0, 8), email]) expect(written.includes(secret)).toBe(false);
    });
  }

  test('Mangopay refuses the person and repeats its data: 502, and nothing of it in the answer nor in the logs', async () => {
    const repeated = JSON.stringify({ Message: `${PERSON.lastName} is refused`, errors: { Email: PERSON.firstName } });
    const { person, post, close } = await started([{ status: 400, body: repeated }]);
    const res = await post('/accounts', person);
    expect([res.statusCode, res.json<{ code: string }>().code]).toEqual([502, 'PROVIDER_REJECTED']);
    const written = res.body + (await close());
    for (const secret of [person.firstName, person.lastName, person.email, person.password]) {
      expect(written.includes(secret)).toBe(false);
    }
  });
});
