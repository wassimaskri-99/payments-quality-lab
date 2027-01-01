import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { adminSettings, type Connection, refusal, sql } from '@support/database';
import { expect, test } from '@support/persistence-test';

const INSUFFICIENT_PRIVILEGE = '42501';
const SERVICES = ['rdsone', 'rdstwo'];

const secret = () => randomBytes(24).toString('hex');
const admin = adminSettings('postgres');
const as = (user: string, password: string, database: string): Connection => ({ ...admin, user, password, database });

// infra/aws/host/init-rds.mjs does on RDS what infra/postgres/init does in the container of the tests. Here: an
// administrator with the rights of the one of RDS, LOGIN CREATEROLE CREATEDB and not a superuser.
test.describe('Roles and databases on RDS (persistence)', () => {
  const password = secret();
  const initialise = async (passwords: Record<string, string>) => {
    const { host, port } = admin;
    const connection = { PGHOST: host, PGPORT: String(port), PGUSER: 'rds_admin', PGPASSWORD: password };
    const env = { ...process.env, ...connection, ...passwords };
    await promisify(execFile)(process.execPath, ['infra/aws/host/init-rds.mjs', ...SERVICES], { env });
  };
  const passwordsOfARun = () =>
    Object.fromEntries(
      SERVICES.flatMap(name => ['MIGRATOR', 'APP'].map(role => [`${name.toUpperCase()}_${role}_PASSWORD`, secret()])),
    );

  test.beforeAll(async () => {
    await sql(admin, `CREATE ROLE rds_admin LOGIN CREATEROLE CREATEDB PASSWORD '${password}'`);
    await sql(admin, 'GRANT CONNECT ON DATABASE postgres TO rds_admin');
  });
  test.afterAll(async () => {
    for (const service of SERVICES) await sql(admin, `DROP DATABASE IF EXISTS ${service} WITH (FORCE)`);
    for (const service of SERVICES) await sql(admin, `DROP ROLE IF EXISTS ${service}_app, ${service}_migrator`);
    await sql(admin, 'REVOKE CONNECT ON DATABASE postgres FROM rds_admin');
    await sql(admin, 'DROP ROLE rds_admin');
  });

  test('created without a superuser, and a second run only changes the passwords', async () => {
    await initialise(passwordsOfARun());
    const passwords = passwordsOfARun();
    await initialise(passwords);
    const roleOf = (service: string, role: string, database = service) =>
      as(`${service}_${role}`, passwords[`${service}_${role}_PASSWORD`.toUpperCase()] ?? '', database);

    await sql(roleOf('rdsone', 'migrator'), 'CREATE TABLE app.kept (id int)');
    for (const statement of ['CREATE TABLE app.intruder (id int)', 'CREATE SCHEMA intruder', 'SELECT * FROM app.kept'])
      expect((await refusal(roleOf('rdsone', 'app'), statement))?.code).toBe(INSUFFICIENT_PRIVILEGE);
    for (const database of ['rdstwo', 'postgres', 'payments'])
      expect((await refusal(roleOf('rdsone', 'app', database), 'SELECT 1'))?.code).toBe(INSUFFICIENT_PRIVILEGE);
    const roles = await sql(
      admin,
      `SELECT rolsuper OR rolcreatedb OR rolcreaterole AS powerful FROM pg_roles WHERE rolname LIKE 'rds%\\_app' OR rolname LIKE 'rds%\\_migrator'`,
    );
    expect(roles).toEqual(Array(4).fill({ powerful: false }));
  });

  test('a short or missing password stops it before any change, and is not shown', async () => {
    const error = await initialise({ ...passwordsOfARun(), RDSONE_MIGRATOR_PASSWORD: 'too-short' }).catch(
      (e: { stderr: string }) => e.stderr,
    );
    expect(error).toContain('RDSONE_MIGRATOR_PASSWORD must have 24 characters at least');
    expect(error).not.toContain('too-short');
  });
});
