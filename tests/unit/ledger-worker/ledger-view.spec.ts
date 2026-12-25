import type { AddressInfo } from 'node:net';
import { test, expect } from '@playwright/test';
import { startLedgerView } from '@ledger-worker/interface/http/ledger-view';

test.describe('ledger-worker HTTP view (unit)', () => {
  test('storage down: /entries answers 503 without the cause, /health and /stats still answer', async () => {
    const stats = { processed: 1, duplicates: 2, deadLettered: 3 };
    const down = () => Promise.reject(new Error('password of ledger_app refused'));
    const ledger = { list: down, totals: down };
    const server = startLedgerView({ ledger, stats: () => stats }, 0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const get = async (path: string) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
      return [res.status, await res.json()];
    };
    expect(await get('/entries')).toEqual([
      503,
      { code: 'STORAGE_UNAVAILABLE', message: 'Storage unavailable, retry later' },
    ]);
    expect((await get('/totals'))[0]).toBe(503);
    expect(await get('/health')).toEqual([200, { status: 'ok' }]);
    expect(await get('/stats')).toEqual([200, stats]);
    expect(await get('/other')).toEqual([404, { code: 'NOT_FOUND', message: 'unknown route' }]);
    expect(await get('/entries?resourceId=%00')).toEqual([
      400,
      { code: 'VALIDATION_ERROR', message: 'resourceId has a character that is not allowed' },
    ]);
    expect(await get('//')).toEqual([400, { code: 'VALIDATION_ERROR', message: 'unreadable URL' }]);
    expect(await get('/health')).toEqual([200, { status: 'ok' }]); // still alive
    server.close();
  });

  test('GET /totals gives the sums of the ledger, as the contract says', async () => {
    const totals = [{ currency: 'EUR', credits: 5000, debits: 1000 }];
    const ledger = { list: () => Promise.resolve([]), totals: () => Promise.resolve(totals) };
    const stats = { processed: 0, duplicates: 0, deadLettered: 0 };
    const server = startLedgerView({ ledger, stats: () => stats }, 0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/totals`);
    expect([res.status, await res.json()]).toEqual([200, totals]);
    server.close();
  });
});
