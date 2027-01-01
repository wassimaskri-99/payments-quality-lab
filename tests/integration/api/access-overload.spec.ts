import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { HIGH_LIMITS } from '@support/limits';
import { startScriptedMangopay } from '@support/scripted-mangopay';

// An API of its own: the one of the other tests is not slowed down.
async function started() {
  // one Mangopay user for each sign-up
  const mangopay = await startScriptedMangopay(
    Array.from({ length: 100 }, (_, i) => ({ body: `{"Id":"user_m_${i}"}` })),
  );
  const app = buildApp(loadConfig({ ...HIGH_LIMITS, LOG: 'off', MANGOPAY_BASE_URL: mangopay.url }));
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const post = (path: string, body: object, key = newKey()) =>
    fetch(url + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    });
  const stop = async () => {
    await app.close();
    await mangopay.stop();
  };
  return { url, post, mangopay, stop };
}
const stranger = () => ({ email: `${randomUUID()}@example.com`, password: 'a guess' });
const newPerson = () => ({
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: `ada.${randomUUID()}@example.com`,
  password: randomBytes(24).toString('base64url'),
});

test.describe('Too many passwords to compare', () => {
  test('60 sign-ins at once: /health and /ready answer before they end; 22 at least are compared, the others told to wait', async () => {
    const { url, post, stop } = await started();
    const flood = Array.from({ length: 60 }, () => post('/session', stranger()));
    let ended = false;
    const answered = Promise.all(flood).finally(() => {
      ended = true;
    });
    expect((await Promise.race(flood)).status).toBe(429); // the queue is full from now on
    for (const path of ['/health', '/ready', '/health', '/ready']) {
      expect((await fetch(url + path)).status, path).toBe(200);
    }
    expect(ended).toBe(false); // the answers above did not wait for the passwords
    const answers = await answered;
    const refused = answers.filter(res => res.status === 429);
    const compared = answers.filter(res => res.status === 401);
    expect(compared.length).toBeGreaterThanOrEqual(22); // exactly 22 in password-hasher.spec.ts; here one can end meanwhile
    expect(compared.length + refused.length).toBe(60);
    for (const res of refused) {
      const body = (await res.json()) as { readonly code: string };
      expect(validateAgainst('Error', body)).toEqual([]);
      expect([body.code, res.headers.get('retry-after')]).toEqual(['TOO_MANY_ATTEMPTS', '2']);
    }
    await stop();
  });

  test('60 sign-ups at once: Mangopay is asked only for the accepted ones; a refused one works later with its key', async () => {
    const { post, mangopay, stop } = await started();
    const people = Array.from({ length: 60 }, () => ({ person: newPerson(), key: newKey() }));
    const statuses = await Promise.all(people.map(async p => (await post('/accounts', p.person, p.key)).status));
    expect(new Set(statuses)).toEqual(new Set([201, 429]));
    expect(mangopay.calls).toHaveLength(statuses.filter(status => status === 201).length);
    const { person, key } = people[statuses.indexOf(429)] ?? { person: newPerson(), key: newKey() };
    expect((await post('/accounts', person, key)).status).toBe(201);
    expect((await post('/session', { email: person.email, password: person.password })).status).toBe(200);
    await stop();
  });
});
