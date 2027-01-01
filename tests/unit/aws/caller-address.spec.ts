import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ApiProcess } from '@support/service-process';
import { expect, test } from '@playwright/test';

const freePort = async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
};

const ALLOWED = 3;

/** What this test started: stopped even when it fails, or the next run would speak to the API of this one. */
const started: (() => unknown)[] = [];
test.afterEach(async () => {
  for (const stop of started.splice(0)) await stop();
});

// On AWS: caller -> CloudFront -> gateway -> payments-api. CloudFront writes the address it saw at the end of X-Forwarded-For,
// after what the caller wrote; the gateway adds nothing (infra/aws/gateway.mjs); payments-api only believes the gateway.
test('behind CloudFront and the gateway, each caller has its own limit, and cannot choose its address', async () => {
  const port = await freePort();
  const api = new ApiProcess({
    PERSISTENCE: 'memory',
    LOG: 'off',
    TRUSTED_PROXIES: '127.0.0.1', // here the gateway; on AWS the network of the containers
    BEHIND_HTTPS: '1',
    RATE_LIMIT_PASSWORDS_PER_MINUTE: String(ALLOWED),
  });
  started.push(() => api.stop());
  await api.start();
  const gateway = spawn(process.execPath, ['infra/aws/gateway.mjs'], {
    env: { ...process.env, PORT: String(port), API_URL: api.url },
  });
  started.push(() => gateway.kill());
  const ready = () =>
    fetch(`http://127.0.0.1:${port}/health`).then(
      answer => answer.ok,
      () => false,
    );
  await expect.poll(ready).toBe(true);

  /** As CloudFront sends it. A body that is refused: the limit is counted before it is read, and no password is hashed. */
  const signIn = async (caller: string, forged?: string) => {
    const forwarded = [forged, caller].filter(Boolean).join(', ');
    const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': forwarded };
    return (await fetch(`http://127.0.0.1:${port}/session`, { method: 'POST', headers, body: '{}' })).status;
  };
  const [first, second] = ['203.0.113.1', '203.0.113.2'];
  for (let call = 1; call <= ALLOWED; call++) expect(await signIn(first)).toBe(400);
  expect(await signIn(first)).toBe(429);
  for (const forged of [second, '198.51.100.9', '127.0.0.1', `${second}, 127.0.0.1`])
    expect(await signIn(first, forged), `pretends to be ${forged}`).toBe(429);
  for (let call = 1; call <= ALLOWED; call++) expect(await signIn(second)).toBe(400); // nobody has used its allowance
  expect(await signIn(second)).toBe(429);
});
