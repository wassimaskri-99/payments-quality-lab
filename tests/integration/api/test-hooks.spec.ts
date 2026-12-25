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
