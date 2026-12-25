import { once } from 'node:events';
import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import { expect, test } from '@playwright/test';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { signedInOn } from '@support/sessions';
import { startScriptedMangopay } from '@support/scripted-mangopay';
import { rawConnection, unfinishedRequest } from '@support/unfinished-request';
import { validateAgainst } from '@support/contract';
import { appWithCapturedLogs } from './captured-logs';

/** The next connection has sent its first bytes, and the server has read them. */
async function requestBegun(server: Server): Promise<void> {
  const [socket] = (await once(server, 'connection')) as [Socket];
  await expect.poll(() => socket.bytesRead).toBeGreaterThan(0);
}

test('a request completed on an open connection after the stop began is served, then its connection closed (memory)', async () => {
  const app = buildApp(loadConfig({ LOG: 'off', TEST_HOOKS: '1', TEST_SESSIONS: '1' }));
  const session = await signedInOn(app, { role: 'admin' });
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const connected = requestBegun(app.server);
  const late = await unfinishedRequest(url, '/payins/pay_000000000000', session);
  await connected;
  const closed = app.close();
  await expect.poll(() => app.server.listening).toBe(false);

  const answer = await late.complete();
  expect([answer.status, JSON.parse(answer.body)]).toEqual([404, { code: 'NOT_FOUND', message: 'Pay-in not found' }]);
  expect(answer.headers).toMatch(/^x-request-id: [0-9a-f-]{36}$/im);
  expect(answer.headers).toMatch(/^connection: close$/im);
  await closed;
});

test('an address that cannot be decoded, completed after the stop began: its connection is closed too', async () => {
  const app = buildApp(loadConfig({ LOG: 'off' }));
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const connected = requestBegun(app.server);
  const late = await unfinishedRequest(url, '/users/%zz');
  await connected;
  const closed = app.close();
  await expect.poll(() => app.server.listening).toBe(false);

  const answer = await Promise.race([late.complete(), new Promise(resolve => setTimeout(resolve, 2000, 'still open'))]);
  app.server.closeAllConnections();
  await closed;
  expect(answer).toMatchObject({ status: 400, headers: expect.stringMatching(/^connection: close$/im) });
});

const BODY_NEVER_SENT = [
  'POST /users HTTP/1.1',
  'Host: api',
  'Content-Type: application/json',
  'Idempotency-Key: 0123456789abcdef',
  'Content-Length: 100',
  '',
  '{"firstName":"Ada"',
].join('\r\n');
const HEADERS_NEVER_ENDED = 'GET /health HTTP/1.1\r\nHost: api\r\n';

/** Shorter than the 10 s of the API. */
const receiveIn = (server: Server, ms: number) => Object.assign(server, { headersTimeout: ms, requestTimeout: ms });

test.describe('A client that does not finish (unit, real app on a port)', () => {
  /** The API on a free port; `config` = environment variables. */
  const started = async (config: Record<string, string> = {}) => {
    const { app, lines } = appWithCapturedLogs(config);
    return { app, lines, url: await app.listen({ port: 0, host: '127.0.0.1' }) };
  };

  for (const [what, bytes] of [
    ['a body never sent', BODY_NEVER_SENT],
    ['headers never ended', HEADERS_NEVER_ENDED],
  ] as const) {
    test(`stop with ${what}: its connection is cut at the deadline, and the stop ends`, async () => {
      const { app, lines, url } = await started({ SHUTDOWN_REQUESTS_TIMEOUT_MS: '300' });
      const connected = requestBegun(app.server);
      const client = await rawConnection(url, bytes);
      await connected;
      const start = Date.now();
      await app.close();
      expect(Date.now() - start).toBeGreaterThanOrEqual(295); // a timer can fire a little early
      expect((await client.answer().catch(() => ({ body: '' }))).body).toBe('');
      expect(lines.filter(l => l['msg'] === 'requests not finished in time, connections cut')).toHaveLength(1);
      expect(lines.filter(l => Number(l['level']) >= 50)).toEqual([]);
    });
  }

  test('stop with a connection that has sent nothing: closed at once, nothing waits for it', async () => {
    const { app, lines, url } = await started({ SHUTDOWN_REQUESTS_TIMEOUT_MS: '3000' });
    const connected = once(app.server, 'connection');
    const silent = await rawConnection(url, '');
    await connected;
    const start = Date.now();
    await app.close();
    expect(Date.now() - start).toBeLessThan(2000);
    expect((await silent.answer()).headers).toBe('');
    expect(lines.some(l => String(l['msg']).includes('cut'))).toBe(false);
  });

  test('stop just after the bytes of requests have arrived, before the server has read them: they are answered', async () => {
    const { app, url } = await started();
    const late = Array.from({ length: 10 }, () => unfinishedRequest(url, '/health'));
    const last = await Promise.all(late); // sent, perhaps not even accepted by the server
    const closed = app.close();
    await expect.poll(() => app.server.listening).toBe(false);
    const answers = await Promise.all(last.map(request => request.complete()));
    expect(answers.map(({ status }) => status)).toEqual(Array.from({ length: 10 }, () => 200));
    await closed;
  });

  test('running: a body never sent is refused with 408, { code, message } and an X-Request-Id', async () => {
    const { app, lines, url } = await started();
    expect(app.server).toMatchObject({ requestTimeout: 10_000, headersTimeout: 10_000 });
    receiveIn(app.server, 100);
    const answer = await (await rawConnection(url, BODY_NEVER_SENT)).answer();
    expect(answer.status).toBe(408);
    expect(validateAgainst('Error', JSON.parse(answer.body))).toEqual([]);
    expect(answer.headers).toMatch(/^x-request-id: [0-9a-f-]{36}$/im);
    await app.close();
    expect(lines.filter(l => l['msg'] === 'unreadable request refused')).toHaveLength(1);
    expect(lines.filter(l => Number(l['level']) >= 50)).toEqual([]);
  });

  test('a slow answer is not cut: the time to receive a request is over, its answer comes later', async () => {
    const mangopay = await startScriptedMangopay([
      { body: '{"Id":"user_m_1"}', after: new Promise(resolve => setTimeout(resolve, 2500)) },
    ]);
    const { app, url } = await started({ MANGOPAY_BASE_URL: mangopay.url });
    receiveIn(app.server, 100); // checked every second: at least twice during the answer
    const res = await fetch(`${url}/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': '0123456789abcdef' },
      body: JSON.stringify({ firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' }),
    });
    expect(res.status).toBe(201);
    await app.close();
    await mangopay.stop();
  });

  test('stop: a request that ends before the deadline is answered, and the stop does not wait for the deadline', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    const mangopay = await startScriptedMangopay([{ body: '{"Id":"user_m_1"}', after: held }]);
    const { app, lines, url } = await started({ MANGOPAY_BASE_URL: mangopay.url });
    const running = fetch(`${url}/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': '0123456789abcdef' },
      body: JSON.stringify({ firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' }),
    });
    await expect.poll(() => mangopay.calls.length).toBe(1);
    const closed = app.close();
    release();
    expect((await running).status).toBe(201);
    await closed; // the default deadline is longer than the timeout of this test
    expect(lines.some(l => String(l['msg']).includes('cut'))).toBe(false);
    await mangopay.stop();
  });
});
