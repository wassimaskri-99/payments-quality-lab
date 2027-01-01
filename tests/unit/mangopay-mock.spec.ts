import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { newKey } from '@support/keys';

const freePort = async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
};

/** The real mock in its own process, and the notifications it sends. */
async function started(env: Record<string, string> = {}) {
  const notified: string[] = [];
  const hook = createServer((req, res) => {
    const query = new URL(req.url ?? '/', 'http://hook').searchParams;
    notified.push(`${query.get('EventType')} ${query.get('RessourceId')}`);
    res.end();
  }).listen(0, '127.0.0.1');
  await once(hook, 'listening');
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', 'tsx', 'mocks/mangopay/server.ts'], {
    env: {
      ...process.env,
      MANGOPAY_MOCK_PORT: String(port),
      HOOK_URL: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/`,
      HOOK_DELAY_MS: '50',
      ...env,
    },
  });
  const url = `http://127.0.0.1:${port}`;
  const call = async (method: string, path: string, body?: object, key: string = newKey()) => {
    const init = { method, headers: { 'Idempotency-Key': key }, ...(body ? { body: JSON.stringify(body) } : {}) };
    const res = await fetch(`${url}/v2.01/c${path}`, init);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  await expect
    .poll(() =>
      fetch(`${url}/secure-mode/none`).then(
        r => r.status,
        () => 0,
      ),
    )
    .toBe(404);
  const eur = (Amount: number) => ({ Currency: 'EUR', Amount });
  const newPayin = async () => {
    const request = { AuthorId: 'user_m_1', DebitedFunds: eur(2500), ReturnURL: 'http://shop.example.com/' };
    return String((await call('POST', '/payins/card/web', request)).body['Id']);
  };
  const paid = async () => {
    const id = await newPayin();
    await fetch(`${url}/secure-mode/${id}/pay`, { method: 'POST', redirect: 'manual' });
    return id;
  };
  const refund = (payin: string, Amount: number, key?: string, AuthorId = 'user_m_1') =>
    call('POST', `/payins/${payin}/refunds`, { AuthorId, DebitedFunds: eur(Amount), Fees: eur(0) }, key);
  const stop = async () => {
    child.kill();
    await once(child, 'exit');
    hook.close();
  };
  return { url, notified, call, newPayin, paid, refund, stop };
}

test('Mangopay mock: refunds are remembered, limited to the pay-in, done once per key, and notified', async () => {
  const { notified, call, newPayin, paid, refund, stop } = await started();
  const [payin, waiting] = [await paid(), await newPayin()];
  const key = newKey();
  const made = await refund(payin, 1000, key);
  expect(made).toMatchObject({ status: 200, body: { Status: 'SUCCEEDED', InitialTransactionId: payin } });
  const id = String(made.body['Id']);
  expect(await call('GET', `/refunds/${id}`)).toMatchObject({ status: 200, body: { Id: id, Status: 'SUCCEEDED' } });
  expect((await refund(payin, 1000, key)).status).toBe(409);
  expect((await call('GET', `/responses/${key}`)).body).toMatchObject({ StatusCode: '200', Resource: { Id: id } });
  expect((await refund(payin, 1501)).status).toBe(400);
  expect((await refund(payin, 1, newKey(), 'user_m_2')).status).toBe(400);
  expect((await refund(waiting, 1)).status).toBe(400);
  expect((await refund('unknown', 1)).status).toBe(404);
  expect((await call('GET', '/refunds/unknown')).status).toBe(404);
  expect((await refund(payin, 1500)).status).toBe(200);
  await expect.poll(() => notified).toContain(`PAYIN_REFUND_SUCCEEDED ${id}`);
  await stop();
});

test('Mangopay mock with REFUND_RESULT=later: CREATED first, the result comes before its notification', async () => {
  const { notified, call, paid, refund, stop } = await started({ REFUND_RESULT: 'later' });
  const { body } = await refund(await paid(), 1000);
  expect(body['Status']).toBe('CREATED');
  await expect.poll(() => notified).toContain(`PAYIN_REFUND_SUCCEEDED ${body['Id']}`);
  expect((await call('GET', `/refunds/${body['Id']}`)).body['Status']).toBe('SUCCEEDED');
  await stop();
});

test('Mangopay mock behind another address: it sends the payer to its public one', async () => {
  const { call, stop } = await started({ MANGOPAY_MOCK_PUBLIC_URL: 'https://demo.example.com' });
  const DebitedFunds = { Currency: 'EUR', Amount: 2500 };
  const request = { AuthorId: 'user_m_1', DebitedFunds, ReturnURL: 'https://demo.example.com/' };
  const { body } = await call('POST', '/payins/card/web', request);
  expect(body['RedirectURL']).toBe(`https://demo.example.com/secure-mode/${body['Id']}`);
  await stop();
});

test('Mangopay mock with MANGOPAY_MOCK_STATE_FILE: a payment of yesterday can still be refunded after a stop', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'mangopay-mock-'));
  const env = { MANGOPAY_MOCK_STATE_FILE: join(folder, 'state.json') };
  const before = await started(env);
  const [payin, key] = [await before.paid(), newKey()];
  expect((await before.refund(payin, 1000, key)).status).toBe(200);
  await before.stop();

  const after = await started(env);
  expect((await after.call('GET', `/payins/${payin}`)).body['Status']).toBe('SUCCEEDED');
  expect((await after.refund(payin, 1000, key)).status).toBe(409);
  expect((await after.refund(payin, 1501)).status).toBe(400);
  expect((await after.refund(payin, 1500)).status).toBe(200);
  await after.stop();
  rmSync(folder, { recursive: true });
});

test('Mangopay mock: its payment page runs no script and is in no frame', async () => {
  const { url, newPayin, stop } = await started();
  const page = await fetch(`${url}/secure-mode/${await newPayin()}`);
  const policy = page.headers.get('content-security-policy') ?? '';
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("frame-ancestors 'none'");
  await stop();
});
