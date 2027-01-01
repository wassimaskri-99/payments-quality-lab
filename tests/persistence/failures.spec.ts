import type { FastifyInstance } from 'fastify';
import { Client } from 'pg';
import { PostgresDatabase } from '@payments-api/infrastructure/persistence/postgres/postgres-database';
import { PostgresIdempotencyRecords } from '@payments-api/infrastructure/persistence/postgres/postgres-idempotency-records';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { adminSettings, appSettings, poolSettings, sql } from '@support/database';
import { newKey } from '@support/keys';
import { expect, test } from '@support/persistence-test';
import { LANE } from '@support/ports';
import { signedInOn } from '@support/sessions';
import { faults, resetWireMock, WIREMOCK } from '@support/wiremock';

const payload = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada.lovelace@example.com' };

// Failures produced by PostgreSQL itself (a lost network is in outage.spec.ts).
test.describe('Failures inside PostgreSQL (persistence)', () => {
  let app: FastifyInstance;
  let admin: Client;
  let logs: string[];
  let session: { cookie: string }; // of an admin

  test.beforeEach(async ({ freshDatabase }) => {
    await resetWireMock();
    admin = new Client(adminSettings(freshDatabase));
    await admin.connect();
    const { user, password } = appSettings(freshDatabase);
    logs = [];
    app = buildApp(
      loadConfig({
        PERSISTENCE: 'postgres',
        DB_PORT: String(LANE.postgres),
        DB_NAME: freshDatabase,
        DB_USER: user,
        DB_PASSWORD: password,
        DB_QUERY_TIMEOUT_MS: '300',
        MANGOPAY_BASE_URL: WIREMOCK,
        IDEMPOTENCY_WAIT_MS: '0',
        TEST_HOOKS: '1',
        TEST_SESSIONS: '1', // for the session
      }),
      { write: line => void logs.push(line) },
    );
    session = await signedInOn(app, { role: 'admin' });
  });
  test.afterEach(async () => {
    await app.close();
    await admin.end();
  });

  const create = (key = newKey()) =>
    app.inject({ method: 'POST', url: '/users', headers: { 'idempotency-key': key }, payload });
  const logged = (msg: string) => logs.map(line => JSON.parse(line)).find(line => line.msg === msg);
  const connectionsOf = async (state: string) =>
    (
      await admin.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND application_name = 'payments-api' AND state LIKE $1`,
        [state],
      )
    ).rows[0].n as number;

  const readsOfPayers = async () =>
    (
      await admin.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND application_name = 'payments-api' AND state = 'active'
           AND query LIKE '%FROM app.payers%'`,
      )
    ).rows[0].n as number;

  test('a statement blocked by a lock: 503, stopped by the server itself (57014), nothing left running', async () => {
    await admin.query('BEGIN');
    await admin.query('LOCK TABLE app.payers IN ACCESS EXCLUSIVE MODE');
    const res = await app.inject({ url: '/users/usr_0123456789ab', headers: session });
    expect([res.statusCode, res.json().code]).toEqual([503, 'STORAGE_UNAVAILABLE']);
    expect(logged('request failed').details.reason).toBe('57014');
    expect(await readsOfPayers()).toBe(0);
    await admin.query('ROLLBACK');
    expect((await app.inject({ url: '/users/usr_0123456789ab', headers: session })).statusCode).toBe(404);
  });

  test('a real deadlock is STORAGE_UNAVAILABLE (40P01): the request can be sent again', async ({ freshDatabase }) => {
    const db = new PostgresDatabase(poolSettings(freshDatabase), () => undefined);
    try {
      await admin.query('BEGIN');
      // the first session whose timer ends is the victim: never this one
      await admin.query("SET LOCAL deadlock_timeout = '1 min'");
      await admin.query('SELECT pg_advisory_xact_lock(2)');
      let adminLock: Promise<unknown> | undefined;
      const victim = db.transaction(async tx => {
        await tx.query('SELECT pg_advisory_xact_lock(1)');
        adminLock = admin.query('SELECT pg_advisory_xact_lock(1)');
        const waiting = "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted";
        await expect.poll(async () => (await sql(adminSettings(freshDatabase), waiting))[0]).toEqual({ n: 1 });
        await tx.query('SELECT pg_advisory_xact_lock(2)'); // closes the cycle
      });
      await expect(victim).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE', details: { reason: '40P01' } });
      await adminLock; // the victim has let go of its lock
    } finally {
      await admin.query('ROLLBACK');
      await db.close();
    }
  });

  test('a violated constraint: 500, named in the log, the refused row (email) nowhere', async () => {
    await admin.query("ALTER TABLE app.payers ADD CONSTRAINT chk_test CHECK (first_name <> 'Ada')");
    const res = await create();
    expect([res.statusCode, res.json()]).toEqual([500, { code: 'INTERNAL_ERROR', message: 'Unexpected error' }]);
    expect(logged('unexpected error').err.message).toContain('SQLSTATE 23514, chk_test');
    expect(logs.join('')).not.toContain(payload.email);
  });

  test('a stored payer the domain refuses is our fault: 500 and a log, not 400', async () => {
    await admin.query(
      "INSERT INTO app.payers VALUES ('usr_0123456789ab', 'user_m_bad', 'Ada', 'Lovelace', 'not-an-email', now())",
    );
    const res = await app.inject({ url: '/users/usr_0123456789ab', headers: session });
    expect([res.statusCode, res.json().code]).toEqual([500, 'INTERNAL_ERROR']);
    expect(logged('unexpected error').err.message).toContain('email-format');
  });

  test('database not migrated: 503 on the API and on /ready, with the cause in the log', async () => {
    await admin.query('DROP TABLE app.payers CASCADE');
    expect((await app.inject({ url: '/users/usr_0123456789ab', headers: session })).statusCode).toBe(503);
    expect((await app.inject('/ready')).statusCode).toBe(503);
    expect(logged('storage not ready')).toMatchObject({ reason: '42P01' });
  });

  test('crash after the payer is stored, before the response is: the retry finds the same payer', async () => {
    // Mangopay creates the user once: the same request then gets 409, and its first answer can be looked up
    await faults.processedOnce(0, {
      StatusCode: '200',
      Resource: { Id: 'user_m_01JCRASHCRASHCRASHCRASH000', ...mangopayUser },
    });
    await admin.query(`CREATE FUNCTION app.crash() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'connection lost' USING ERRCODE = '57P01'; END $$`);
    await admin.query(`CREATE TRIGGER crash BEFORE UPDATE ON app.idempotency_keys FOR EACH ROW
      WHEN (NEW.status = 'completed') EXECUTE FUNCTION app.crash()`);
    const key = newKey();
    expect((await create(key)).statusCode).toBe(503);
    const stored = (await admin.query('SELECT id FROM app.payers')).rows;
    expect(stored).toHaveLength(1);

    await admin.query('DROP TRIGGER crash ON app.idempotency_keys');
    await admin.query("UPDATE app.idempotency_keys SET locked_until = now() - interval '1 s'");
    const retry = await create(key);
    expect([retry.statusCode, retry.json().id]).toEqual([201, stored[0].id]);
    expect((await admin.query('SELECT id FROM app.payers')).rows).toEqual(stored);
  });

  test('closing the app closes the pool, while the process goes on', async () => {
    await create();
    expect(await connectionsOf('%')).toBeGreaterThan(0);
    await app.close();
    await expect.poll(() => connectionsOf('%')).toBe(0);
  });

  test('the purge works by batches and empties a large backlog', async ({ freshDatabase }) => {
    await admin.query(`INSERT INTO app.idempotency_keys (key, request_fingerprint, status, locked_until, expires_at, created_at)
      SELECT 'backlog-key-' || lpad(n::text, 6, '0'), repeat('a', 64), 'in_progress', now(), now() - interval '1 d', now() - interval '2 d'
      FROM generate_series(1, 2500) AS n`);
    const db = new PostgresDatabase(poolSettings(freshDatabase), () => undefined);
    expect(await new PostgresIdempotencyRecords(db, 201).purgeExpired(new Date())).toBe(2500);
    await db.close();
  });
});

const mangopayUser = {
  PersonType: 'NATURAL',
  FirstName: 'Ada',
  LastName: 'Lovelace',
  Email: payload.email,
  UserCategory: 'PAYER',
  CreationDate: 1_766_000_000,
};
