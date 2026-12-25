import { once } from 'node:events';
import { expect, test } from '@playwright/test';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { unfinishedRequest } from '@support/unfinished-request';

test('a request completed on an open connection after the stop began is served, then its connection closed (memory)', async () => {
  const app = buildApp(loadConfig({ LOG: 'off' }));
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const connected = once(app.server, 'connection');
  const late = await unfinishedRequest(url, '/payins/pay_000000000000');
  await connected;
  const closed = app.close();
  await expect.poll(() => app.server.listening).toBe(false);

  const answer = await late.complete();
  expect([answer.status, JSON.parse(answer.body)]).toEqual([404, { code: 'NOT_FOUND', message: 'Pay-in not found' }]);
  expect(answer.headers).toMatch(/^x-request-id: [0-9a-f-]{36}$/im);
  expect(answer.headers).toMatch(/^connection: close$/im);
  await closed;
});
