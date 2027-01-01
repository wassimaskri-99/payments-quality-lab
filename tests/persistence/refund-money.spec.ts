import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ProcessPaymentEvent } from '@ledger-worker/application/use-cases/process-payment-event';
import { AjvEventValidator } from '@ledger-worker/infrastructure/ajv-event-validator';
import { PrometheusMetrics } from '@ledger-worker/infrastructure/prometheus-metrics';
import { PostgresLedgerRepository } from '@ledger-worker/infrastructure/persistence/postgres/postgres-ledger-repository';
import { startLedgerView } from '@ledger-worker/interface/http/ledger-view';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { adminSettings, appSettings, ledgerAppSettings, sql } from '@support/database';
import { newKey } from '@support/keys';
import { expect, test } from '@support/persistence-test';
import { HIGH_LIMITS } from '@support/limits';
import { LANE } from '@support/ports';
import { ApiProcess } from '@support/service-process';
import { adminAccounts, ADMIN_EMAIL } from '../front/admin-account';

// 200 operations on the whole chain, with everything that goes wrong at the same time: two instances of the API, one of them
// killed, answers of Mangopay lost or refused, retries, too much asked, events read twice and in disorder. At the end,
// Mangopay, our database and the ledger must hold the same money, to the cent (docs/adr/0015-refunds.md).
const PAYINS = 80;
const REFUNDS = 120;
const AT_ONCE = 8;
const SEED = 20_261_225; // another one gives another story, the same end

/** The same draws on every run (mulberry32), although two simultaneous operations can take them in another order. */
function randomFrom(seed: number): (below: number) => number {
  let state = seed;
  return below => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

interface Money {
  readonly value: number;
  readonly currency: string;
}
interface Payin {
  readonly id: string;
  readonly providerPayinId: string;
  readonly redirectUrl: string;
  readonly amount: Money;
}

const textOf = async (req: IncomingMessage) => {
  let text = '';
  for await (const chunk of req) text += String(chunk);
  return text;
};
const freePort = async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
};

/** Mangopay (the mock that remembers), behind a network that loses one answer out of four to a refund, and refuses one out of six. */
async function startMangopay(hookUrl: string, random: (below: number) => number) {
  const port = await freePort();
  const env = {
    MANGOPAY_MOCK_PORT: String(port),
    PRISM_PORT: String(LANE.prism),
    HOOK_URL: hookUrl,
    HOOK_DELAY_MS: '50',
  };
  const mock = spawn(process.execPath, ['--import', 'tsx', 'mocks/mangopay/server.ts'], {
    env: { ...process.env, ...env },
    stdio: 'ignore',
  });
  const target = `http://127.0.0.1:${port}`;
  const answers = () =>
    fetch(`${target}/secure-mode/none`).then(
      res => res.status,
      () => 0,
    );
  await expect.poll(answers).toBe(404);

  /** What Mangopay has really given back, by its own ids. */
  const givenBack = new Map<string, { readonly payin: string; readonly amount: Money }>();
  const network = { broken: true, lost: 0, refused: 0 };
  const fateOfNextRefund = (): 'refused' | 'lost' | 'fine' => {
    const draw = network.broken ? random(12) : 11;
    if (draw < 2) return 'refused';
    return draw < 5 ? 'lost' : 'fine';
  };
  const toMock = async (req: IncomingMessage) => {
    const body = await textOf(req);
    const kept = ['authorization', 'content-type', 'idempotency-key'].filter(name => req.headers[name]);
    const headers = Object.fromEntries(kept.map(name => [name, String(req.headers[name])]));
    const res = await fetch(target + req.url, { method: req.method ?? 'GET', headers, ...(body ? { body } : {}) });
    return { status: res.status, text: await res.text() };
  };
  const remember = (refund: string) => {
    const { Id, InitialTransactionId, DebitedFunds } = JSON.parse(refund);
    const amount = { value: DebitedFunds.Amount, currency: DebitedFunds.Currency };
    givenBack.set(Id, { payin: InitialTransactionId, amount });
  };
  const forward = async (req: IncomingMessage, res: ServerResponse) => {
    const isRefund = req.method === 'POST' && req.url?.endsWith('/refunds');
    const fate = isRefund ? fateOfNextRefund() : 'fine';
    if (fate !== 'fine') network[fate]++;
    if (fate === 'refused') return void res.writeHead(503).end();
    const { status, text } = await toMock(req);
    if (isRefund && status === 200) remember(text);
    if (fate === 'lost') return void res.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(text);
  };
  const proxy = createServer((req, res) => void forward(req, res).catch(() => res.destroy())).listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const stop = async () => {
    proxy.close();
    proxy.closeAllConnections();
    mock.kill();
    await once(mock, 'exit');
  };
  return { url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, givenBack, network, stop };
}

const cents = (amounts: readonly Money[]) => {
  const sums: Record<string, number> = { EUR: 0, USD: 0 };
  for (const { value, currency } of amounts) sums[currency] = (sums[currency] ?? 0) + value;
  return sums;
};

test(`${PAYINS} pay-ins and ${REFUNDS} refunds with every accident: Mangopay, the API and the ledger agree to the cent`, async ({
  freshDatabase,
  freshLedger,
}) => {
  test.setTimeout(90_000);
  const random = randomFrom(SEED);
  const hookPort = await freePort();
  const mangopay = await startMangopay(`http://127.0.0.1:${hookPort}/hooks/mangopay`, random);
  const settings = { ...ledgerAppSettings(freshLedger), timeoutMs: 5000 };
  const ledger = new PostgresLedgerRepository(settings, () => undefined);
  const view = startLedgerView(
    { ledger, stats: () => ({ processed: 0, duplicates: 0, deadLettered: 0 }) },
    LANE.workerExtra,
    '127.0.0.1',
  );
  const { user, password: dbPassword } = appSettings(freshDatabase);
  const password = randomBytes(24).toString('base64url');
  const env = {
    PERSISTENCE: 'postgres',
    DB_PORT: String(LANE.postgres),
    DB_NAME: freshDatabase,
    DB_USER: user,
    DB_PASSWORD: dbPassword,
    KAFKA_BROKERS: '',
    TEST_HOOKS: '1',
    TEST_SESSIONS: '1',
    ADMIN_ACCOUNTS: adminAccounts(password),
    MANGOPAY_BASE_URL: mangopay.url,
    LEDGER_URL: `http://127.0.0.1:${LANE.workerExtra}`,
    PROVIDER_BACKOFF_MS: '10',
    PAYIN_RECONCILE_INTERVAL_MS: '200',
    LOG: 'off',
  };
  const killed = new ApiProcess({ ...env, PROVIDER_MAX_ATTEMPTS: '1' });
  const steady = buildApp(loadConfig({ ...HIGH_LIMITS, ...env, PROVIDER_MAX_ATTEMPTS: '2' }));
  const urls = [killed.url, await steady.listen({ port: hookPort, host: '127.0.0.1' })] as const;
  await killed.start();

  /** To one instance or the other; a caller whose connection is cut sends the same request again. */
  const post = async (path: string, body: object, cookie: string, key = newKey()): Promise<Response> => {
    const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': key, Cookie: cookie };
    for (;;) {
      const sent = fetch(urls[random(2)] + path, { method: 'POST', headers, body: JSON.stringify(body) });
      const res = await sent.catch(() => undefined);
      if (res && ![409, 503].includes(res.status)) return res;
      await new Promise(resolve => setTimeout(resolve, 50)); // it is what Retry-After asks for, in shorter
    }
  };
  const cookieOf = (res: Response) => String(res.headers.get('set-cookie')).split(';')[0]!;
  const admin = cookieOf(await post('/session', { email: ADMIN_EMAIL, password }, ''));
  const payer = (await (
    await post('/users', { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' }, '')
  ).json()) as { id: string };
  const owner = cookieOf(await post('/__test/sessions', { role: 'user', payerId: payer.id }, ''));

  const paid: Payin[] = [];
  const pay = async (i: number) => {
    const amount = { value: 100 + random(9900), currency: i % 3 === 0 ? 'USD' : 'EUR' };
    const order = { payerId: payer.id, amount, returnUrl: 'http://localhost:5173/paiements/retour' };
    const payin = (await (await post('/payins', order, owner)).json()) as Payin;
    const choice = i % 8 === 7 ? 'decline' : 'pay';
    await fetch(`${payin.redirectUrl}/${choice}`, { method: 'POST', redirect: 'manual' });
    const statusNow = async () =>
      (
        (await (await fetch(`${urls[1]}/payins/${payin.id}`, { headers: { Cookie: owner } })).json()) as {
          status: string;
        }
      ).status;
    await expect.poll(statusNow, { intervals: [50] }).toBe(choice === 'pay' ? 'SUCCEEDED' : 'FAILED');
    if (choice === 'pay') paid.push(payin);
  };
  const statuses: number[] = [];
  const giveBack = async () => {
    const payin = paid[random(paid.length)]!;
    const { value, currency } = payin.amount;
    const body = { amount: { value: 1 + random(Math.ceil(value * 0.8)), currency } };
    const [path, key] = [`/admin/payins/${payin.id}/refunds`, newKey()];
    const twice = random(4) === 0 ? 2 : 1; // a double click, maybe on the two instances
    const sent = await Promise.all(Array.from({ length: twice }, () => post(path, body, admin, key)));
    statuses.push(...sent.map(res => res.status));
  };
  const inParallel = async (works: readonly (() => Promise<void>)[]) => {
    const waiting = [...works];
    const worker = async () => {
      for (let work = waiting.shift(); work; work = waiting.shift()) await work();
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  };
  const kill = async () => {
    await killed.stop('SIGKILL');
    await killed.start();
  };

  try {
    const payins = Array.from({ length: PAYINS }, (_, i) => () => pay(i));
    const refunds = Array.from({ length: REFUNDS }, () => giveBack);
    await inParallel(payins.slice(0, 40));
    // the other pay-ins among the refunds, and the instance killed twice in the middle of them
    const rest = refunds.flatMap((work, i) => (i % 3 === 0 ? [work, payins[40 + i / 3]!] : [work]));
    await inParallel([...rest.slice(0, 50), kill, ...rest.slice(50, 100), kill, ...rest.slice(100)]);
    expect(new Set(statuses)).toEqual(new Set([201, 422]));

    mangopay.network.broken = false; // 5 minutes later, the network is back
    const database = adminSettings(freshDatabase);
    await sql(
      database,
      `UPDATE app.refunds SET created_at = now() - interval '6 min', updated_at = now() - interval '6 min'
       WHERE status = 'CREATED'`,
    );
    const running = () => sql(database, "SELECT id FROM app.refunds WHERE status = 'CREATED'");
    await expect.poll(running, { timeout: 20_000 }).toEqual([]);

    // Kafka gives each event at least once, in order for one resource only: here twice, the resources mixed
    const events = await sql<{ aggregate_id: string; payload: object }>(
      database,
      'SELECT aggregate_id, payload FROM app.outbox ORDER BY md5(aggregate_id), created_at, id',
    );
    const dead: string[] = [];
    const schema = JSON.parse(readFileSync('contracts/events/payment-event.schema.json', 'utf8')) as object;
    const worker = new ProcessPaymentEvent({
      ledger,
      validator: new AjvEventValidator(schema),
      deadLetters: { send: (_message, reason) => Promise.resolve(void dead.push(reason)) },
      metrics: new PrometheusMetrics(),
      clock: { now: () => new Date() },
    });
    for (const [i, { aggregate_id: key, payload }] of [...events, ...events].entries()) {
      await worker.execute({ key, value: JSON.stringify(payload), partition: 0, offset: String(i) });
    }
    expect(dead).toEqual([]);

    const made = await sql<{ value: number; currency: string; status: string; provider: string | null; payin: string }>(
      database,
      `SELECT r.amount_cents::int AS value, r.currency, r.status, r.provider_refund_id AS provider, p.provider_payin_id AS payin
       FROM app.refunds r JOIN app.payins p ON p.id = r.payin_id`,
    );
    const done = made.filter(({ status }) => status === 'SUCCEEDED');
    const { givenBack, network } = mangopay;
    // the accidents did happen, or this test proves nothing
    expect(Math.min(network.lost, network.refused, statuses.filter(s => s === 422).length)).toBeGreaterThan(5);
    expect(done.map(({ provider }) => provider).sort()).toEqual([...givenBack.keys()].sort());
    expect(cents(done)).toEqual(cents([...givenBack.values()].map(({ amount }) => amount)));
    for (const { providerPayinId, amount } of paid) {
      const back = [...givenBack.values()].filter(({ payin }) => payin === providerPayinId);
      expect(cents(back.map(refund => refund.amount))[amount.currency]).toBeLessThanOrEqual(amount.value);
    }

    const [cashed, back] = [cents(paid.map(({ amount }) => amount)), cents(done)];
    const totals = (await (await fetch(`http://127.0.0.1:${LANE.workerExtra}/totals`)).json()) as readonly {
      readonly currency: string;
      readonly credits: number;
      readonly debits: number;
    }[];
    test.info().annotations.push({
      type: 'numbers',
      description: JSON.stringify({
        paid: paid.length,
        refunds: made.length,
        done: done.length,
        ...network,
        cashed,
        back,
      }),
    });
    expect(Object.fromEntries(totals.map(t => [t.currency, [t.credits, t.debits]]))).toEqual({
      EUR: [cashed['EUR'], back['EUR']],
      USD: [cashed['USD'], back['USD']],
    });
    const dashboard = (await (await fetch(`${urls[1]}/admin/dashboard`, { headers: { Cookie: admin } })).json()) as {
      ledger: readonly { gap: number }[];
    };
    expect(dashboard.ledger.map(({ gap }) => gap)).toEqual([0, 0]);
  } finally {
    await Promise.all([killed.stop(), steady.close(), mangopay.stop()]);
    view.close();
    await ledger.close();
  }
});
