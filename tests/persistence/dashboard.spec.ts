import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { InMemoryLedgerRepository } from '@ledger-worker/infrastructure/persistence/in-memory-ledger-repository';
import { PostgresLedgerRepository } from '@ledger-worker/infrastructure/persistence/postgres/postgres-ledger-repository';
import { startLedgerView } from '@ledger-worker/interface/http/ledger-view';
import { PostgresAccountRepository } from '@payments-api/infrastructure/persistence/postgres/postgres-account-repository';
import { PostgresDashboardFigures } from '@payments-api/infrastructure/persistence/postgres/postgres-dashboard-figures';
import { PostgresDatabase } from '@payments-api/infrastructure/persistence/postgres/postgres-database';
import { PostgresLoginAttempts } from '@payments-api/infrastructure/persistence/postgres/postgres-login-attempts';
import { PostgresPayerRepository } from '@payments-api/infrastructure/persistence/postgres/postgres-payer-repository';
import { PostgresSessionRepository } from '@payments-api/infrastructure/persistence/postgres/postgres-session-repository';
import { PostgresUnitOfWork } from '@payments-api/infrastructure/persistence/postgres/postgres-unit-of-work';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { validateAgainst } from '@support/contract';
import {
  appSettings,
  ledgerAppSettings,
  ledgerMigratorSettings,
  migratorSettings,
  poolSettings,
  sql,
} from '@support/database';
import { expect, test } from '@support/persistence-test';
import { LANE } from '@support/ports';
import { signedInOn } from '@support/sessions';
import { dashboardFiguresSuite } from '@support/suites/dashboard-figures.suite';

let db: PostgresDatabase;
test.beforeEach(({ freshDatabase }) => {
  db = new PostgresDatabase(poolSettings(freshDatabase), () => undefined);
});
test.afterEach(() => db.close());

dashboardFiguresSuite(test, 'PostgreSQL', () => ({
  unitOfWork: new PostgresUnitOfWork(db),
  payers: new PostgresPayerRepository(db),
  accounts: new PostgresAccountRepository(db),
  sessions: new PostgresSessionRepository(db),
  attempts: new PostgresLoginAttempts(db),
  figures: new PostgresDashboardFigures(db),
}));

const seed = (name: string) => readFileSync(`scripts/db/seed/${name}.sql`, 'utf8');
const stats = () => ({ processed: 0, duplicates: 0, deadLettered: 0 });

test.describe('GET /admin/dashboard on the demo data (persistence)', () => {
  let app: FastifyInstance | undefined;
  test.afterEach(() => app?.close());

  const dashboardOf = async (database: string, ledgerUrl: string) => {
    const { user, password } = appSettings(database);
    app = buildApp(
      loadConfig({
        PERSISTENCE: 'postgres',
        DB_PORT: String(LANE.postgres),
        DB_NAME: database,
        DB_USER: user,
        DB_PASSWORD: password,
        LEDGER_URL: ledgerUrl,
        PAYIN_RECONCILE_INTERVAL_MS: '86400000',
        MANGOPAY_BASE_URL: 'http://127.0.0.1:1',
        TEST_HOOKS: '1',
        TEST_SESSIONS: '1',
        LOG: 'off',
      }),
    );
    const headers = await signedInOn(app, { role: 'admin' });
    const url = '/admin/dashboard?from=2026-12-15T00:00:00Z&to=2026-12-19T00:00:00Z';
    const res = await app.inject({ url, headers });
    expect(res.statusCode, res.body).toBe(200);
    expect(validateAgainst('Dashboard', res.json())).toEqual([]);
    return res.json();
  };

  test('its totals are those of the seed, and the ledger agrees to the cent', async ({
    freshDatabase,
    freshLedger,
  }) => {
    await sql(
      migratorSettings(freshDatabase),
      `BEGIN;${seed('scenarios')}${seed('payments')}${seed('accounts')};COMMIT`,
    );
    await sql(ledgerMigratorSettings(freshLedger), `BEGIN;${seed('scenarios')}${seed('ledger')};COMMIT`);
    const settings = { ...ledgerAppSettings(freshLedger), timeoutMs: 5000 };
    const ledger = new PostgresLedgerRepository(settings, () => undefined);
    const view = startLedgerView({ ledger, stats }, LANE.workerExtra, '127.0.0.1');
    try {
      const {
        totals,
        failureRate,
        ledger: compared,
        alerts,
      } = await dashboardOf(freshDatabase, `http://127.0.0.1:${LANE.workerExtra}`);
      const sum = (key: string) =>
        totals.reduce((n: number, t: Record<string, { count: number }>) => n + (t[key]?.count ?? 0), 0);
      expect([sum('created'), sum('succeeded'), sum('failed')]).toEqual([1, 7, 4]);
      expect(failureRate).toBe(0.3636);
      expect(compared.map((c: { currency: string; gap: number }) => [c.currency, c.gap])).toEqual([
        ['EUR', 0],
        ['USD', 0],
      ]);
      expect(alerts).not.toContain('LEDGER_GAP');
      expect(alerts).toContain('FAILURE_RATE_HIGH');
    } finally {
      view.close();
      await ledger.close();
    }
  });

  test('an empty ledger in front of settled pay-ins: LEDGER_GAP', async ({ freshDatabase }) => {
    await sql(
      migratorSettings(freshDatabase),
      `BEGIN;${seed('scenarios')}${seed('payments')}${seed('accounts')};COMMIT`,
    );
    const view = startLedgerView({ ledger: new InMemoryLedgerRepository(), stats }, LANE.workerExtra, '127.0.0.1');
    const { alerts } = await dashboardOf(freshDatabase, `http://127.0.0.1:${LANE.workerExtra}`);
    view.close();
    expect(alerts).toContain('LEDGER_GAP');
  });
});
