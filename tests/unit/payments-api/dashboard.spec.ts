import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import type { DashboardFigures, Figures } from '@payments-api/application/ports/dashboard-figures';
import type { LedgerReader } from '@payments-api/application/ports/ledger-reader';
import { ReadDashboard } from '@payments-api/application/use-cases/read-dashboard';
import { alertsFor, type Situation } from '@payments-api/domain/dashboard/alerts';
import { HttpLedgerReader } from '@payments-api/infrastructure/ledger/http-ledger-reader';
import { signedInOn } from '@support/sessions';
import { appWithCapturedLogs } from './captured-logs';
import { context, fixedClock } from './fakes';

const NOW = '2026-12-25T15:00:00.000Z';
const before = (ms: number) => new Date(Date.parse(NOW) - ms);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

test.describe('Alerts of the dashboard (unit): each one at its limit', () => {
  const quietGap = (gap: number) => ({ gap, recent: { received: 0, given: 0 } });
  const busyGap = (gap: number) => ({ gap, recent: { received: 2500, given: 1000 } });
  const quiet: Situation = {
    succeeded: 9,
    failed: 1,
    payinsWithoutResult: { count: 0, abandoned: 0 },
    refundsWithoutResult: { count: 0, abandoned: 0 },
    endedWithoutNotification: 0,
    comparisons: [quietGap(0), quietGap(0)],
  };
  for (const [what, change, expected] of [
    ['nothing to say: 10 % exactly', {}, []],
    ['above 10 % with 10 finished', { succeeded: 8, failed: 2 }, ['FAILURE_RATE_HIGH']],
    ['above 10 % with 9 finished', { succeeded: 0, failed: 9 }, []],
    ['just above 10 %', { succeeded: 899, failed: 101 }, ['FAILURE_RATE_HIGH']],
    ['a pay-in late', { payinsWithoutResult: { count: 1, abandoned: 0 } }, ['PAYINS_WITHOUT_RESULT']],
    ['a pay-in given up', { payinsWithoutResult: { count: 0, abandoned: 1 } }, ['PAYINS_WITHOUT_RESULT']],
    ['a refund late', { refundsWithoutResult: { count: 1, abandoned: 0 } }, ['REFUNDS_WITHOUT_RESULT']],
    ['a refund given up', { refundsWithoutResult: { count: 0, abandoned: 1 } }, ['REFUNDS_WITHOUT_RESULT']],
    ['two pay-ins in a row without their notification', { endedWithoutNotification: 2 }, []],
    ['three', { endedWithoutNotification: 3 }, ['NOTIFICATIONS_MISSING']],
    ['a cent missing, nothing recent', { comparisons: [quietGap(0), quietGap(1)] }, ['LEDGER_GAP']],
    ['a cent too many, nothing recent', { comparisons: [quietGap(-1)] }, ['LEDGER_GAP']],
    ['opposite gaps of two currencies', { comparisons: [quietGap(-1), quietGap(1)] }, ['LEDGER_GAP']],
    ['all that was just received is not recorded yet', { comparisons: [busyGap(2500)] }, []],
    ['a cent more is missing than what was just received', { comparisons: [busyGap(2501)] }, ['LEDGER_GAP']],
    // the limit of this rule: LedgerGapLasting (infra/monitoring/alerts.yml) tells it after 40 minutes
    ['a credit lost for ever, hidden by what was just received', { comparisons: [busyGap(1)] }, []],
    ['all that was just given back is not recorded yet', { comparisons: [busyGap(-1000)] }, []],
    ['a cent more than that too many', { comparisons: [busyGap(-1001)] }, ['LEDGER_GAP']],
    ['traffic in another currency', { comparisons: [busyGap(0), quietGap(1)] }, ['LEDGER_GAP']],
    ['no ledger', { comparisons: undefined }, ['LEDGER_UNAVAILABLE']],
  ] as const) {
    test(`${what}: ${expected.join(', ') || 'none'}`, () => {
      expect(alertsFor({ ...quiet, ...change })).toEqual(expected);
    });
  }

  test('several at once, always in the same order', () => {
    const waiting = { count: 1, abandoned: 1 };
    const worst = {
      ...quiet,
      failed: 10,
      payinsWithoutResult: waiting,
      refundsWithoutResult: waiting,
      endedWithoutNotification: 3,
      comparisons: undefined,
    };
    expect(alertsFor(worst)).toEqual([
      'FAILURE_RATE_HIGH',
      'PAYINS_WITHOUT_RESULT',
      'REFUNDS_WITHOUT_RESULT',
      'NOTIFICATIONS_MISSING',
      'LEDGER_UNAVAILABLE',
    ]);
  });
});

test.describe('ReadDashboard use case (unit)', () => {
  const nothing: Figures = {
    payins: [],
    refunds: [],
    payinsWithoutResult: { count: 0, abandoned: 0 },
    refundsWithoutResult: { count: 0, abandoned: 0 },
    endedWithoutNotification: 0,
    settled: [],
  };
  function setUp(figures: Partial<Figures> = {}, ledger?: LedgerReader['totals']) {
    const asked: Parameters<DashboardFigures['read']>[0][] = [];
    const order: string[] = [];
    const problems: unknown[] = [];
    const dashboard = new ReadDashboard({
      figures: {
        read: query => {
          asked.push(query);
          order.push('figures');
          return Promise.resolve({ ...nothing, ...figures });
        },
      },
      ledger: ledger && {
        totals: ctx => {
          order.push('ledger');
          return ledger(ctx);
        },
      },
      clock: fixedClock(NOW),
      onLedgerProblem: error => void problems.push(error),
    });
    return { asked, order, problems, read: (period = {}) => dashboard.execute(period, context()) };
  }

  test('without dates: the last 24 hours; the limits of the operations without a result are those of the reconciliation', async () => {
    const { asked, read } = setUp();
    expect(await read()).toMatchObject({ from: before(DAY).toISOString(), to: NOW });
    expect(asked).toEqual([
      {
        from: before(DAY),
        to: new Date(NOW),
        latePayins: { from: before(7 * DAY), to: before(20 * MINUTE) },
        lateRefunds: { readFrom: before(7 * DAY), askedFrom: before(23 * 60 * MINUTE), to: before(5 * MINUTE) },
        settledAfter: before(5 * MINUTE),
        endedAfter: before(3 * DAY),
      },
    ]);
  });

  test('one date only: 24 hours before `to`, or from `from` until now', async () => {
    const { read } = setUp();
    expect(await read({ to: before(DAY) })).toMatchObject({ from: before(2 * DAY).toISOString() });
    expect(await read({ from: before(3 * DAY) })).toMatchObject({ from: before(3 * DAY).toISOString(), to: NOW });
  });

  for (const [what, period, ok] of [
    ['90 days', { from: before(90 * DAY) }, true],
    ['90 days and a millisecond', { from: before(90 * DAY + 1) }, false],
    ['nothing', { from: new Date(NOW), to: new Date(NOW) }, false],
    ['the end before the start', { from: before(1), to: before(2) }, false],
  ] as const) {
    test(`a period of ${what}: ${ok ? 'accepted' : 'VALIDATION_ERROR'}`, async () => {
      const { asked, read } = setUp();
      const answer = read(period);
      if (ok) await answer;
      else {
        const message = 'from must be before to, by 90 days at most';
        await expect(answer).rejects.toMatchObject({ code: 'VALIDATION_ERROR', message });
      }
      expect(asked).toHaveLength(ok ? 1 : 0);
    });
  }

  test('totals: one item for each currency used, also by a refund only; zero where there is nothing', async () => {
    const { read } = setUp({
      payins: [
        { currency: 'EUR', status: 'SUCCEEDED', count: 2, value: 5000 },
        { currency: 'EUR', status: 'FAILED', count: 1, value: 2500 },
        { currency: 'USD', status: 'CREATED', count: 1, value: 100 },
      ],
      refunds: [
        { currency: 'EUR', count: 1, value: 1000 },
        { currency: 'GBP', count: 3, value: 30 },
      ],
    });
    const { totals, failureRate } = await read();
    const none = { count: 0, value: 0 };
    expect(totals).toEqual([
      {
        currency: 'EUR',
        created: none,
        succeeded: { count: 2, value: 5000 },
        failed: { count: 1, value: 2500 },
        refunded: { count: 1, value: 1000 },
      },
      { currency: 'GBP', created: none, succeeded: none, failed: none, refunded: { count: 3, value: 30 } },
      { currency: 'USD', created: { count: 1, value: 100 }, succeeded: none, failed: none, refunded: none },
    ]);
    expect(failureRate).toBe(0.3333);
  });

  test('no finished pay-in: no failure rate', async () => {
    const payins = [{ currency: 'EUR', status: 'CREATED', count: 1, value: 1 }] as const;
    expect(await setUp({ payins }).read()).not.toHaveProperty('failureRate');
  });

  test('comparison with the ledger, currency by currency; the ledger is read first', async () => {
    const settled = [
      { currency: 'EUR', value: 4000, recent: { received: 0, given: 0 } },
      { currency: 'USD', value: 100, recent: { received: 99, given: 0 } },
    ] as const;
    const { order, problems, read } = setUp({ settled }, () =>
      Promise.resolve([
        { currency: 'EUR', credits: 5000, debits: 1000 },
        { currency: 'GBP', credits: 7, debits: 0 },
      ]),
    );
    const { ledger, alerts } = await read();
    expect(ledger).toEqual([
      { currency: 'EUR', credits: 5000, debits: 1000, gap: 0 },
      { currency: 'GBP', credits: 7, debits: 0, gap: -7 },
      { currency: 'USD', credits: 0, debits: 0, gap: 100 },
    ]);
    expect(alerts).toEqual(['LEDGER_GAP']);
    // a result stored in between is then seen as recent: no false alert
    expect(order).toEqual(['ledger', 'figures']);
    expect(problems).toEqual([]);
  });

  test('steady traffic: silent while the gap is not larger than what was just settled, even if a credit is lost', async () => {
    const recent = { received: 2500, given: 0 };
    const gapOf = (credits: number, currency: 'EUR' | 'GBP' = 'EUR') =>
      setUp({ settled: [{ currency: 'EUR', value: 10_000, recent }] }, () =>
        Promise.resolve([{ currency, credits, debits: 0 }]),
      )
        .read()
        .then(({ alerts }) => alerts);
    expect(await gapOf(7500)).toEqual([]);
    expect(await gapOf(7499)).toEqual(['LEDGER_GAP']);
    expect(await gapOf(1, 'GBP')).toEqual(['LEDGER_GAP']); // nothing of ours in this currency
  });

  test('ledger not configured or not answering: everything else is there, with LEDGER_UNAVAILABLE', async () => {
    const down = new Error('ledger down');
    for (const [reader, told] of [
      [undefined, []],
      [() => Promise.reject(down), [down]],
    ] as const) {
      const { problems, read } = setUp({}, reader);
      const answer = await read();
      expect(answer).not.toHaveProperty('ledger');
      expect(answer.alerts).toEqual(['LEDGER_UNAVAILABLE']);
      expect(problems).toEqual(told);
    }
  });
});

test.describe('HttpLedgerReader (unit, real HTTP)', () => {
  async function readFrom(answer: (res: ServerResponse) => void) {
    const requests: string[] = [];
    const server = createServer((req, res) => {
      requests.push(`${req.method} ${req.url} ${req.headers['x-request-id']}`);
      answer(res);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const outcome = await new HttpLedgerReader({ url, timeoutMs: 200 })
      .totals(context())
      .catch((e: Error) => e.message);
    server.closeAllConnections();
    server.close();
    return { outcome, requests };
  }
  const totals = [{ currency: 'EUR', credits: 5000, debits: 1000 }];

  test('reads GET /totals once, with the X-Request-Id', async () => {
    const { outcome, requests } = await readFrom(res => res.end(JSON.stringify(totals)));
    expect(outcome).toEqual(totals);
    expect(requests).toEqual([`GET /totals ${context().requestId}`]);
  });

  for (const [what, answer, message] of [
    ['503', (res: ServerResponse) => void res.writeHead(503).end('{}'), 'Ledger answered 503'],
    ['a page', (res: ServerResponse) => void res.end('<html>'), 'Ledger answer is not readable'],
    ['another shape', (res: ServerResponse) => void res.end('[{"currency":"EUR"}]'), 'Ledger answer is not readable'],
    [
      'an unknown currency',
      (res: ServerResponse) => void res.end('[{"currency":"TND","credits":1,"debits":0}]'),
      'Ledger answer is not readable',
    ],
    [
      'cents that are not integers',
      (res: ServerResponse) => void res.end('[{"currency":"EUR","credits":1.5,"debits":0}]'),
      'Ledger answer is not readable',
    ],
    ['no list', (res: ServerResponse) => void res.end('{}'), 'Ledger answer is not readable'],
    ['nothing in time', () => undefined, 'Ledger unreachable or too slow'],
    ['a body that never ends', (res: ServerResponse) => void res.write('['), 'Ledger unreachable or too slow'],
    ['a cut connection', (res: ServerResponse) => void res.destroy(), 'Ledger unreachable or too slow'],
  ] as const) {
    test(`${what}: a failure, after one try`, async () => {
      const { outcome, requests } = await readFrom(answer);
      expect(outcome).toBe(message);
      expect(requests).toHaveLength(1);
    });
  }
});

test('a ledger that never answers: the dashboard comes after 2 s all the same, and the logs say why (real app)', async () => {
  const silent = createServer(() => undefined);
  await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
  const LEDGER_URL = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
  const { app, lines } = appWithCapturedLogs({ TEST_HOOKS: '1', TEST_SESSIONS: '1', LEDGER_URL });
  const headers = await signedInOn(app, { role: 'admin' });
  const start = Date.now();
  const res = await app.inject({ url: '/admin/dashboard', headers });
  expect(Date.now() - start).toBeLessThan(3000);
  expect([res.statusCode, res.json().alerts]).toEqual([200, ['LEDGER_UNAVAILABLE']]);
  expect(lines.find(l => String(l['msg']).startsWith('ledger not read'))).toMatchObject({
    reason: 'Ledger unreachable or too slow',
  });
  await app.close();
  silent.closeAllConnections();
  silent.close();
});
