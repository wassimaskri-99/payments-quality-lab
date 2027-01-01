import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { test, expect } from '@playwright/test';
import Ajv from 'ajv';
import yaml from 'js-yaml';
import { InMemoryLedgerRepository } from '@ledger-worker/infrastructure/persistence/in-memory-ledger-repository';
import { type LedgerViewDeps, startLedgerView } from '@ledger-worker/interface/http/ledger-view';
import { aCredit, aDebit, aProcessedEvent } from '@support/suites/ledger-repository.suite';

type Ledger = LedgerViewDeps['ledger'];
const none = () => Promise.resolve([]);
const EMPTY: Ledger = { list: none, totals: none, balances: none };

/** Status and body of one request to a view of this ledger. */
async function getFrom(ledger: Ledger, path: string): Promise<[number, unknown]> {
  const stats = { processed: 0, duplicates: 0, deadLettered: 0 };
  const server = startLedgerView({ ledger, stats: () => stats }, 0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
  const body: unknown = await res.json();
  server.close();
  return [res.status, body];
}

const ajv = new Ajv({ strict: false, allErrors: true });
ajv.addSchema(yaml.load(readFileSync('contracts/ledger-view.yaml', 'utf8')) as object, 'ledger-view');
const BALANCES = 'ledger-view#/paths/~1balances/get/responses/200/content/application~1json/schema';

test.describe('ledger-worker HTTP view (unit)', () => {
  test('storage down: /entries answers 503 without the cause, /health and /stats still answer', async () => {
    const stats = { processed: 1, duplicates: 2, deadLettered: 3 };
    const down = () => Promise.reject(new Error('password of ledger_app refused'));
    const ledger = { list: down, totals: down, balances: down };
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
    expect((await get('/balances'))[0]).toBe(503);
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
    expect(await getFrom({ ...EMPTY, totals: () => Promise.resolve(totals) }, '/totals')).toEqual([200, totals]);
  });

  test('GET /balances gives each account, as the contract says', async () => {
    const ledger = new InMemoryLedgerRepository();
    const [paid, refunded] = [aProcessedEvent(), aProcessedEvent()];
    await ledger.record(paid, aCredit(paid.eventId));
    await ledger.record(refunded, aDebit(refunded.eventId));
    const [status, body] = await getFrom(ledger, '/balances');
    const eur = { currency: 'EUR', balance: 1500 };
    expect([status, body]).toEqual([
      200,
      [
        { account: 'beneficiary_payable', type: 'liability', ...eur, debits: 1000, credits: 2500 },
        { account: 'mangopay_clearing', type: 'asset', ...eur, debits: 2500, credits: 1000 },
      ],
    ]);
    const validate = ajv.getSchema(BALANCES)!;
    validate(body);
    expect(validate.errors).toBeNull();
  });

  test('GET /balances of an empty ledger is an empty list', async () => {
    expect(await getFrom(new InMemoryLedgerRepository(), '/balances')).toEqual([200, []]);
  });
});
