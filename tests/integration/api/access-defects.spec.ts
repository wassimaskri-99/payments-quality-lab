import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { newKey } from '@support/keys';
import { HIGH_LIMITS } from '@support/limits';
import { startScriptedMangopay } from '@support/scripted-mangopay';

// Defects of the sign-in found by the attacks of T2 (docs/adr/0014-accounts-sessions-authorisation.md).
async function started() {
  const mangopay = await startScriptedMangopay([{ body: '{"Id":"user_m_1"}' }]);
  const app = buildApp(loadConfig({ ...HIGH_LIMITS, LOG: 'off', MANGOPAY_BASE_URL: mangopay.url }));
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const post = (path: string, body: object, key = newKey()) =>
    fetch(url + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    });
  const [email, password] = [`ada.${randomUUID()}@example.com`, randomBytes(24).toString('base64url')];
  const [person, key] = [{ firstName: 'Ada', lastName: 'Lovelace', email, password }, newKey()];
  expect((await post('/accounts', person, key)).status).toBe(201);
  const stop = async () => {
    await app.close();
    await mangopay.stop();
  };
  return { post, person, key, stop };
}

test.describe('Defects of the sign-in', () => {
  test('refused because the server is busy, the right password is not a wrong attempt: it signs in once the server is free', async () => {
    const { post, person, stop } = await started();
    const { email, password } = person;
    const stranger = () => ({ email: `${randomUUID()}@example.com`, password: 'a guess' });
    const flood = Array.from({ length: 60 }, () => post('/session', stranger()));
    await Promise.race(flood); // the queue of scrypt is full
    // the person tries again and again, as Retry-After: 2 says; at once here, not to wait 20 s
    await Promise.all(Array.from({ length: 12 }, () => post('/session', { email, password })));
    await Promise.all(flood);
    const res = await post('/session', { email, password });
    expect([res.status, res.headers.get('retry-after')]).toEqual([200, null]);
    await stop();
  });

  test('guessing a password with the replay of POST /accounts is limited like the sign-in', async () => {
    const { post, person, key, stop } = await started();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await post('/accounts', { ...person, password: `a wrong guess ${i}` }, key)).status);
    }
    expect(statuses.slice(-2)).toEqual([429, 429]);
    await stop();
  });

  test('the replay of POST /accounts and the sign-in share one limit: changing the route gives no other guess', async () => {
    const { post, person, key, stop } = await started();
    const signIn = (password: string) => post('/session', { email: person.email.toUpperCase(), password });
    for (let i = 0; i < 5; i++) {
      expect((await post('/accounts', { ...person, password: `a wrong guess ${i}` }, key)).status).toBe(422);
      expect((await signIn(`a wrong guess ${i}`)).status).toBe(401);
    }
    const refused = [await signIn(person.password), await post('/accounts', person, key)];
    expect(refused.map(res => res.status)).toEqual([429, 429]);
    expect(Number(refused[1]?.headers.get('retry-after'))).toBeGreaterThan(60);
    await stop();
  });
});
