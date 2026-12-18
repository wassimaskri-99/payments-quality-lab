import { createServer } from 'node:http';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { adminSettings, migrate, sql } from './database';
import { LANE } from './ports';

// Started by playwright.config.ts before the API (webServer): a real PostgreSQL 18 in a container, prepared by
// the same init script as docker compose, then migrated. Databases left ready for the tests:
//   payments           migrated, used by the API under test
//   payments_empty     before any migration (template of the migration tests)
//   payments_template  migrated and empty (template of the database of each test worker)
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
  await sql(adminSettings('postgres'), 'CREATE DATABASE payments_empty TEMPLATE payments OWNER payments_migrator');
  await migrate('payments', 'up');
  await sql(adminSettings('postgres'), 'CREATE DATABASE payments_template TEMPLATE payments OWNER payments_migrator');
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
