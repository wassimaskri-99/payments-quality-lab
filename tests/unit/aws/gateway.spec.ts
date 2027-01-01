import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';

interface Seen {
  readonly by: string;
  readonly url: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** An upstream that tells what it received. */
async function upstream(by: string) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => (body += String(chunk)));
    req.on('end', () => {
      res.writeHead(201, { 'Set-Cookie': ['a=1', 'b=2'] });
      res.end(JSON.stringify({ by, url: req.url, headers: req.headers, body } satisfies Seen));
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

async function freePort(): Promise<number> {
  const { server } = await upstream('nobody');
  const { port } = server.address() as AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function started() {
  const [api, mangopay, port] = [await upstream('api'), await upstream('mangopay'), await freePort()];
  const env = { ...process.env, PORT: String(port), API_URL: api.url, MANGOPAY_MOCK_URL: mangopay.url };
  const child = spawn(process.execPath, ['infra/aws/gateway.mjs'], { env });
  await expect
    .poll(() =>
      fetch(`http://127.0.0.1:${port}/`).then(
        r => r.status,
        () => 0,
      ),
    )
    .toBe(201);
  const stop = async () => {
    const exit = once(child, 'exit');
    child.kill('SIGTERM');
    mangopay.server.close();
    api.server.close();
    return (await exit)[0] as number;
  };
  return { url: `http://127.0.0.1:${port}`, port, api, stop };
}

test('gateway: the payment page goes to the simulator, everything else to the API', async () => {
  const { url, stop } = await started();
  const by = async (path: string) => ((await (await fetch(`${url}${path}`)).json()) as Seen).by;
  expect(await by('/secure-mode/payin_m_1')).toBe('mangopay');
  expect(await by('/secure-mode/payin_m_1/pay')).toBe('mangopay');
  for (const path of [
    '/health',
    '/payins?limit=2',
    '/v2.01/mock-client/payins/1',
    '/secure-mode/',
    '/secure-mode/a/b/c',
  ])
    expect(await by(path)).toBe('api');
  expect(await stop()).toBe(0);
});

test('gateway: a path that climbs out of the payment page never reaches the simulator', async () => {
  const { port, stop } = await started();
  const climb = request({ port, host: '127.0.0.1', path: '/secure-mode/../v2.01/mock-client/payins/card/web' }).end();
  const [answer] = (await once(climb, 'response')) as [AsyncIterable<Buffer>];
  let text = '';
  for await (const chunk of answer) text += String(chunk);
  expect((JSON.parse(text) as Seen).by).toBe('api');
  await stop();
});

test('gateway: method, body, cookies and X-Forwarded-For pass unchanged', async () => {
  const { url, stop } = await started();
  const headers = { Cookie: 'session=1', 'X-Forwarded-For': '203.0.113.9, 198.51.100.7', 'Idempotency-Key': 'k' };
  const answer = await fetch(`${url}/payins`, { method: 'POST', headers, body: '{"a":1}' });
  expect(answer.status).toBe(201);
  expect(answer.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  const seen = (await answer.json()) as Seen;
  expect(seen.body).toBe('{"a":1}');
  expect(seen.headers).toMatchObject({
    cookie: 'session=1',
    'x-forwarded-for': '203.0.113.9, 198.51.100.7',
    'idempotency-key': 'k',
  });
  await stop();
});

test('gateway: an API that is down is a 503 with the shape of the contract', async () => {
  const { url, api, stop } = await started();
  api.server.closeAllConnections();
  await new Promise(resolve => api.server.close(resolve));
  const answer = await fetch(`${url}/health`);
  expect(answer.status).toBe(503);
  expect(await answer.json()).toEqual({ code: 'SERVICE_UNAVAILABLE', message: 'The service is starting or stopped' });
  await stop();
});

test('gateway: an API cut in the middle of a request is a 503, and the gateway goes on', async () => {
  const { url, api, stop } = await started();
  api.server.removeAllListeners('request').once('request', req => req.socket.destroy());
  expect((await fetch(`${url}/payins`, { method: 'POST', body: '{}' })).status).toBe(503);
  api.server.on('request', (_, res) => res.writeHead(204).end());
  expect((await fetch(`${url}/health`)).status).toBe(204);
  await stop();
});
