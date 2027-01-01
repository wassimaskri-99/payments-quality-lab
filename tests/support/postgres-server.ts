import { createServer } from 'node:http';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { adminSettings, migrate, sql } from './database';
import { LANE } from './ports';

// Started by playwright.config.ts before the API (webServer): a real PostgreSQL 18 in a container, prepared by
// the same init script as docker compose, then migrated. Databases left ready for the tests:
//   payments, ledger                     migrated, used by the API and the worker under test
//   payments_empty, ledger_empty         before any migration (templates of the migration tests)
//   payments_template, ledger_template   migrated and empty (templates of the databases of the tests)
// Ryuk (pinned) removes the container if this process is killed; globalTeardown stops it explicitly.
process.env['RYUK_CONTAINER_IMAGE'] = 'testcontainers/ryuk:0.14.0';

async function start(): Promise<StartedTestContainer> {
  const passwords = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] =>
      /^(POSTGRES|PAYMENTS|LEDGER)_.*PASSWORD$/.test(e[0]),
    ),
  );
  const container = await new GenericContainer('postgres:18.7-alpine')
    .withEnvironment(passwords)
    .withCopyDirectoriesToContainer([
      { source: 'infra/postgres/init', target: '/docker-entrypoint-initdb.d', mode: 0o755 },
    ])
    .withExposedPorts({ container: 5432, host: LANE.postgres })
    .withTmpFs({ '/var/lib/postgresql': 'rw' })
    .withCommand(['postgres', '-c', 'fsync=off', '-c', 'max_connections=200'])
    // the image starts a first server for the init scripts, then the real one
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();
  for (const service of ['payments', 'ledger'] as const) {
    const copyAs = (name: string) =>
      sql(adminSettings('postgres'), `CREATE DATABASE ${name} TEMPLATE ${service} OWNER ${service}_migrator`);
    await copyAs(`${service}_empty`);
    await migrate(service, service, 'up');
    await copyAs(`${service}_template`);
  }
  return container;
}

void start().then(container => {
  let stopped: Promise<unknown> | undefined;
  const stop = () => (stopped ??= container.stop());
  const server = createServer((req, res) => {
    if (req.url !== '/stop') return res.end('ready');
    return void stop().then(() => res.end('stopped'));
  }).listen(LANE.postgresControl, '127.0.0.1');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void stop().then(() => server.close(() => process.exit(0))));
  }
});
