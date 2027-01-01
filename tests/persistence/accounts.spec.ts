import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { adminSettings, appSettings, refusal, sql } from '@support/database';
import { insert, type Row } from '@support/insert';
import { newKey } from '@support/keys';
import { expect, test } from '@support/persistence-test';
import { LANE } from '@support/ports';
import { aHash } from '@support/suites/account-repository.suite';
import { resetWireMock, userCalls, WIREMOCK } from '@support/wiremock';

const settings = (database: string) => {
  const { user, password } = appSettings(database);
  return {
    PERSISTENCE: 'postgres',
    DB_PORT: String(LANE.postgres),
    DB_NAME: database,
    DB_USER: user,
    DB_PASSWORD: password,
    MANGOPAY_BASE_URL: WIREMOCK,
    IDEMPOTENCY_WAIT_MS: '0',
  };
};
const person = () => ({
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: `ada.${randomUUID()}@example.com`,
  password: `a sentence is easier ${randomUUID()}`,
});

test.describe('Sign-up and stored accounts (persistence)', () => {
  let app: FastifyInstance;
  let logs: string[];

  test.beforeEach(async ({ freshDatabase }) => {
    await resetWireMock();
    logs = [];
    app = buildApp(loadConfig(settings(freshDatabase)), { write: line => void logs.push(line) });
  });
  test.afterEach(() => app.close());

  const signUp = (payload: object, key = newKey()) =>
    app.inject({ method: 'POST', url: '/accounts', headers: { 'idempotency-key': key }, payload });
  const counts = (database: string) =>
    sql(
      adminSettings(database),
      'SELECT (SELECT count(*)::int FROM app.payers) AS payers, (SELECT count(*)::int FROM app.accounts) AS accounts',
    );

  test('two simultaneous sign-ups with one e-mail in two cases: 201 and 409, one payer, one account', async ({
    freshDatabase,
  }) => {
    const ada = person();
    const answers = await Promise.all([signUp(ada), signUp({ ...ada, email: ada.email.toUpperCase() })]);
    expect(answers.map(r => r.statusCode).sort()).toEqual([201, 409]);
    expect(await counts(freshDatabase)).toEqual([{ payers: 1, accounts: 1 }]);
    expect((await signUp(ada)).statusCode).toBe(409);
    expect((await userCalls()).length).toBeLessThanOrEqual(2); // the last one never reached Mangopay
  });

  test('the account cannot be written: no payer either, and the same key works later', async ({ freshDatabase }) => {
    const db = adminSettings(freshDatabase);
    await sql(
      db,
      `CREATE FUNCTION app.crash() RETURNS trigger LANGUAGE plpgsql AS
       $$ BEGIN RAISE EXCEPTION 'connection lost' USING ERRCODE = '57P01'; END $$`,
    );
    await sql(db, 'CREATE TRIGGER crash BEFORE INSERT ON app.accounts FOR EACH ROW EXECUTE FUNCTION app.crash()');
    const [ada, key] = [person(), newKey()];
    expect((await signUp(ada, key)).statusCode).toBe(503);
    expect(await counts(freshDatabase)).toEqual([{ payers: 0, accounts: 0 }]);
    await sql(db, 'DROP TRIGGER crash ON app.accounts');
    expect((await signUp(ada, key)).statusCode).toBe(201);
    expect(await counts(freshDatabase)).toEqual([{ payers: 1, accounts: 1 }]);
  });

  test('neither the password nor a fast hash of it is in the database, the logs or an answer', async ({
    freshDatabase,
  }) => {
    const [ada, key] = [person(), newKey()];
    const seen = [
      await signUp(ada, key),
      await signUp({ ...ada, password: person().password }, key),
      await signUp(ada),
    ];
    expect(seen.map(r => r.statusCode)).toEqual([201, 422, 409]);
    const db = adminSettings(freshDatabase);
    const [accounts, payers, keys] = await Promise.all(
      ['accounts', 'payers', 'idempotency_keys'].map(table =>
        sql(db, `SELECT coalesce(string_agg(t::text, ' '), '') AS rows FROM app.${table} AS t`),
      ),
    );
    const everything = JSON.stringify([accounts, payers, keys, logs, seen.map(r => r.body)]);
    const { firstName, lastName, email, password } = ada;
    const fast = (content: string) => createHash('sha256').update(content).digest('hex');
    for (const secret of [
      password,
      fast(password),
      fast(JSON.stringify(['account', firstName, lastName, email, password])),
    ]) {
      expect(everything).not.toContain(secret);
    }
    expect(logs.join('')).not.toContain(email);
    expect(logs.join('')).not.toContain('scrypt:');
  });
});

test.describe('Constraints of app.accounts (persistence)', () => {
  const aPayerRow = (id: string): Row => ({
    id,
    provider_user_id: `user_m_${id}`,
    first_name: 'Ada',
    last_name: 'Lovelace',
    email: 'ada@example.com',
    created_at: new Date(),
  });
  const write = (database: string, table: string, row: Row) => {
    const { statement, values } = insert(table, row);
    return refusal(appSettings(database), statement, values);
  };
  /** A valid account, for a payer that exists. */
  const anAccount = async (database: string, changes: Row = {}): Promise<Row> => {
    const unique = randomBytes(6).toString('hex');
    expect(await write(database, 'payers', aPayerRow(`usr_${unique}`))).toBeUndefined();
    return {
      id: `acc_${unique}`,
      email: `ada.${unique}@example.com`,
      password_hash: aHash(),
      role: 'user',
      payer_id: `usr_${unique}`,
      created_at: new Date(),
      ...changes,
    };
  };

  test('a user with its payer and an admin without one are accepted', async ({ database }) => {
    expect(await write(database, 'accounts', await anAccount(database))).toBeUndefined();
    const admin = await anAccount(database, { role: 'admin', payer_id: null });
    expect(await write(database, 'accounts', admin)).toBeUndefined();
  });

  for (const [what, changes, constraint] of [
    ['an id without acc_', { id: 'usr_0123456789ab' }, 'chk_accounts_id'],
    ['an e-mail in upper case', { email: 'Ada@example.com' }, 'chk_accounts_email'],
    ['an e-mail of 255 characters', { email: 'x'.repeat(255) }, 'chk_accounts_email'],
    ['a password in clear', { password_hash: 'a sentence is easier' }, 'chk_accounts_password_hash'],
    ['a SHA-256 as a hash', { password_hash: 'a'.repeat(64) }, 'chk_accounts_password_hash'],
    ['another role', { role: 'root', payer_id: null }, 'chk_accounts_role'],
    ['a user without a payer', { payer_id: null }, 'chk_accounts_role_payer_id'],
    ['an admin with a payer', { role: 'admin' }, 'chk_accounts_role_payer_id'],
  ] as const) {
    test(`refuses ${what}`, async ({ database }) => {
      const row = await anAccount(database, changes);
      expect(await write(database, 'accounts', row)).toEqual({ code: '23514', constraint });
    });
  }

  for (const [column, constraint] of [
    ['id', 'pk_accounts'],
    ['email', 'uq_accounts_email'],
    ['payer_id', 'uq_accounts_payer_id'],
  ] as const) {
    test(`refuses the same ${column} twice`, async ({ database }) => {
      const first = await anAccount(database);
      await write(database, 'accounts', first);
      const second = await anAccount(database, { [column]: first[column] });
      expect(await write(database, 'accounts', second)).toEqual({ code: '23505', constraint });
    });
  }

  test('refuses an unknown payer, and a column left empty', async ({ database }) => {
    const unknown = await anAccount(database, { payer_id: 'usr_unknown00000' });
    expect(await write(database, 'accounts', unknown)).toEqual({ code: '23503', constraint: 'fk_accounts_payer_id' });
    for (const column of ['id', 'email', 'password_hash', 'role', 'created_at']) {
      const row = await anAccount(database, { [column]: null });
      expect((await write(database, 'accounts', row))?.code, column).toBe('23502');
    }
  });
});
