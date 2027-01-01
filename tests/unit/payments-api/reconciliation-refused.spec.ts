import { expect, test } from '@playwright/test';
import { ProviderFailure } from '@payments-api/application/ports/payment-provider';
import { fromProvider } from '@payments-api/application/use-cases/provider-call';
import { ReconcilePayins } from '@payments-api/application/use-cases/reconcile-payins';
import { ReconcileRefunds } from '@payments-api/application/use-cases/reconcile-refunds';
import type { Reconciliation, ReconciliationDeps } from '@payments-api/application/use-cases/reconciliation';
import { SettlePayin } from '@payments-api/application/use-cases/settle-payin';
import { noopMetrics } from '@payments-api/infrastructure/metrics/noop-metrics';
import { MangopayClient } from '@payments-api/infrastructure/mangopay/mangopay-client';
import { MangopayPayinGateway } from '@payments-api/infrastructure/mangopay/mangopay-payin-gateway';
import { aContext, aPayin } from '@support/payment-events';
import { startScriptedMangopay } from '@support/scripted-mangopay';
import { aPayer } from '@support/suites/payer-repository.suite';
import { aRefund } from '@support/suites/refund-repository.suite';
import { anAdmin } from '@support/suites/session-storage.suite';
import { fixedClock, inMemoryStores } from './fakes';

const NOW = new Date('2026-12-17T15:00:00.000Z');
const HOUR = 3_600_000;
const clock = fixedClock(NOW.toISOString());
const deps: ReconciliationDeps = { clock, newRequestId: () => '33333333-3333-4333-8333-333333333333' };

type Settle = (item: { readonly id: string }) => Promise<boolean>;
type Stores = ReturnType<typeof inMemoryStores>;
interface Late {
  readonly ids: readonly string[];
  readonly reconcile: Pick<Reconciliation<never>, 'execute'>;
}

/** Late pay-ins, one every second, the oldest first. */
async function storePayins({ payers, unitOfWork }: Stores, count: number) {
  const payer = await payers.save(aPayer());
  const payins = Array.from({ length: count }, (_, i) =>
    aPayin(payer.id, new Date(NOW.getTime() - 5 * HOUR + i * 1000)),
  );
  for (const payin of payins) await unitOfWork.run(stores => stores.payins.create(payin, aContext()));
  return payins;
}

async function latePayins(count: number, execute: Settle): Promise<Late> {
  const stores = inMemoryStores();
  const payins = await storePayins(stores, count);
  const { unitOfWork } = stores;
  return {
    ids: payins.map(p => p.id),
    reconcile: new ReconcilePayins({ ...deps, metrics: noopMetrics, unitOfWork, settlePayin: { execute } }),
  };
}

async function lateRefunds(count: number, execute: Settle): Promise<Late> {
  const stores = inMemoryStores();
  const payins = await storePayins(stores, count);
  const { unitOfWork } = stores;
  const refunds = payins.map(payin => aRefund(payin, anAdmin(), { createdAt: payin.createdAt }));
  for (const refund of refunds) await unitOfWork.run(({ refunds: table }) => table.create(refund));
  const reconcile = new ReconcileRefunds({ ...deps, unitOfWork, settleRefund: { execute } });
  return { ids: refunds.map(r => r.id), reconcile };
}

/** `count` late operations; Mangopay refuses each one with the status given by `refusalOf`, or gives its result. */
async function setUp(
  late: typeof latePayins,
  count: number,
  refusalOf: (index: number, pass: number) => number | undefined,
) {
  const read: number[] = [];
  let passes = 0;
  const { ids, reconcile } = await late(count, ({ id }) => {
    const index = ids.indexOf(id);
    read.push(index);
    const status = refusalOf(index, passes);
    if (status === undefined) return Promise.resolve(true);
    return fromProvider(Promise.reject(new ProviderFailure('REJECTED', 'refused', 1, status)));
  });
  /** Those read by one more pass. */
  const pass = async () => {
    passes++;
    const before = read.length;
    const { failures } = await reconcile.execute(new AbortController().signal);
    return { read: read.slice(before), failures: failures.length };
  };
  return { pass };
}

for (const [what, late] of [
  ['pay-ins', latePayins],
  ['refunds', lateRefunds],
] as const) {
  test.describe(`Reconciliation of ${what} that Mangopay refuses to tell (unit)`, () => {
    for (const status of [401, 403]) {
      test(`${status} to everything: three reads end the pass, the next ones read the others`, async () => {
        const { pass } = await setUp(late, 7, (_, n) => (n <= 2 ? status : undefined));
        expect(await pass()).toEqual({ read: [0, 1, 2], failures: 3 });
        expect(await pass()).toEqual({ read: [3, 4, 5], failures: 3 });
        expect(await pass()).toEqual({ read: [6], failures: 0 }); // Mangopay accepts us again
        expect(await pass()).toEqual({ read: [0, 1, 2, 3, 4, 5, 6], failures: 0 });
      });

      test(`${status} to one of them, always: all the others are read at every pass`, async () => {
        const { pass } = await setUp(late, 5, index => (index === 0 ? status : undefined));
        for (let n = 1; n <= 4; n++) expect(await pass()).toEqual({ read: [0, 1, 2, 3, 4], failures: 1 });
      });

      test(`${status} to the three oldest, always: the others are read at the next pass`, async () => {
        const { pass } = await setUp(late, 5, index => (index < 3 ? status : undefined));
        expect((await pass()).read).toEqual([0, 1, 2]);
        expect((await pass()).read).toEqual([3, 4]);
        expect((await pass()).read).toEqual([0, 1, 2]);
      });
    }

    test('any other refusal is about one of them: it never ends the pass', async () => {
      const others = [400, 404, 410, 422, 404, 404];
      const { pass } = await setUp(late, 6, index => others[index]);
      expect((await pass()).read).toEqual([0, 1, 2, 3, 4, 5]);
    });

    test('a 404 between two refusals of our access: Mangopay does answer, the count starts again', async () => {
      const { pass } = await setUp(late, 6, index => [401, 403, 404, 403, 401, 403][index]);
      expect((await pass()).read).toEqual([0, 1, 2, 3, 4, 5]);
    });
  });
}

test('our access to Mangopay refused, 120 late pay-ins: 3 are read in a pass, 6 calls and not 200', async () => {
  const mangopay = await startScriptedMangopay([{ status: 401 }]);
  const stores = inMemoryStores();
  await storePayins(stores, 120);
  const { unitOfWork } = stores;
  const config = { baseUrl: mangopay.url, clientId: 'c', apiKey: 'k', timeoutMs: 1000, maxAttempts: 1 };
  const client = new MangopayClient(
    { ...config, backoffMs: 0, retryAfterMaxMs: 0 },
    { clock, sleep: () => Promise.resolve(), metrics: noopMetrics },
  );
  const provider = new MangopayPayinGateway(client, 'wallet_1');
  const settlePayin = new SettlePayin({ unitOfWork, provider, clock });
  const { failures } = await new ReconcilePayins({ ...deps, metrics: noopMetrics, unitOfWork, settlePayin }).execute(
    new AbortController().signal,
  );
  await mangopay.stop();
  // each pay-in is read again with a new token before the refusal is believed
  expect([failures.length, mangopay.calls.length, mangopay.tokenCalls.length]).toEqual([3, 6, 4]);
});
