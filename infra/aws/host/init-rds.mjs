// The roles and databases of infra/postgres/init, on RDS. That script cannot run there: `postgres` is not a superuser on RDS.
//   - a role that creates another one cannot act as it (PostgreSQL 16): CREATE DATABASE ... OWNER needs the GRANT below
//   - ALTER SYSTEM is refused: log_error_verbosity is in the parameter group (template.yml)
// It can run again: it then sets the passwords it is given. Connection: the variables of libpq (PGHOST, PGSSLMODE...).
// Usage: node init-rds.mjs [service...]   default: payments ledger. Passwords: <SERVICE>_MIGRATOR_PASSWORD, <SERVICE>_APP_PASSWORD
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import pg from 'pg';

const ITERATIONS = 4096;

/** What PostgreSQL stores (RFC 5803), made here: a refused statement is logged by the server, a password would be in it. */
function verifier(variable) {
  const password = process.env[variable];
  if (!/^[\x21-\x7e]{24,}$/.test(password ?? '')) throw new Error(`${variable} must have 24 characters at least`);
  const salt = randomBytes(16);
  const key = pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256');
  const hmac = text => createHmac('sha256', key).update(text).digest();
  const stored = createHash('sha256').update(hmac('Client Key')).digest('base64');
  return `SCRAM-SHA-256$${ITERATIONS}:${salt.toString('base64')}$${stored}:${hmac('Server Key').toString('base64')}`;
}

/** Runs `work` with the connection of the administrator to one database. */
async function on(database, work) {
  const client = new pg.Client({ database });
  await client.connect();
  await work(client).finally(() => client.end());
}

async function role(client, name, variable) {
  const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name]);
  await client.query(`${rowCount ? 'ALTER' : 'CREATE'} ROLE ${name} LOGIN PASSWORD '${verifier(variable)}'`);
}

async function create(service) {
  const [migrator, app] = [`${service}_migrator`, `${service}_app`];
  await on('postgres', async client => {
    await role(client, migrator, `${service.toUpperCase()}_MIGRATOR_PASSWORD`);
    await role(client, app, `${service.toUpperCase()}_APP_PASSWORD`);
    await client.query(`GRANT ${migrator} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE`);
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [service]);
    if (!rowCount) await client.query(`CREATE DATABASE ${service} OWNER ${migrator}`);
    await client.query(`REVOKE ALL ON DATABASE ${service} FROM PUBLIC`);
    await client.query(`GRANT CONNECT ON DATABASE ${service} TO ${app}`);
  });
  await on(service, async client => {
    await client.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
    await client.query(`CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION ${migrator}`);
    await client.query(`GRANT USAGE ON SCHEMA app TO ${app}`);
  });
  console.log(`ok   ${service}: roles and database`);
}

const services = process.argv.length > 2 ? process.argv.slice(2) : ['payments', 'ledger'];
if (!services.every(name => /^[a-z]+$/.test(name))) throw new Error('a service is a name in lower case');
for (const service of services) await create(service);
// the databases that come with the server: empty, and closed too when this administrator owns them
await on('postgres', async client => {
  const { rows } = await client.query(
    "SELECT datname FROM pg_database WHERE datname IN ('postgres', 'template1') AND pg_has_role(datdba, 'USAGE')",
  );
  for (const { datname } of rows) await client.query(`REVOKE CONNECT ON DATABASE ${datname} FROM PUBLIC`);
});
