import { readdirSync, readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';

test('without TEST_HOOKS=1 (preprod, prod) no /__test route exists', async () => {
  const app = buildApp(loadConfig({ LOG: 'off' }));
  for (const [method, url] of [
    ['POST', '/__test/users'],
    ['POST', '/__test/sessions'],
    ['POST', '/__test/payins'],
    ['GET', '/__test/published'],
    ['DELETE', '/__test/published'],
    ['GET', '/__test/outbox'],
    ['PUT', '/__test/event-bus'],
  ] as const) {
    expect((await app.inject({ method, url })).statusCode, `${method} ${url}`).toBe(404);
  }
  await app.close();
});

for (const env of [{ TEST_HOOKS: '1' }, { TEST_SESSIONS: '1' }, { TEST_HOOKS: '1', TEST_SESSIONS: 'true' }]) {
  test(`${JSON.stringify(env)}: nobody gets a session without a password`, async () => {
    const app = buildApp(loadConfig({ LOG: 'off', ...env }));
    const res = await app.inject({ method: 'POST', url: '/__test/sessions', payload: { role: 'admin' } });
    expect([res.statusCode, res.headers['set-cookie']]).toEqual([404, undefined]);
    await app.close();
  });
}

test('no deployed environment asks for the sessions without a password', () => {
  const files = readdirSync('config/env').filter(name => name.endsWith('.env'));
  expect(files.sort()).toEqual(['preprod.env', 'prod.env', 'test.env']);
  for (const file of files) expect(readFileSync(`config/env/${file}`, 'utf8'), file).not.toContain('TEST_SESSIONS=1');
});
