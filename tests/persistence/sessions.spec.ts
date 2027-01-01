import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Password } from '@payments-api/domain/account/value-objects';
import { ScryptPasswordHasher } from '@payments-api/infrastructure/security/scrypt-password-hasher';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { adminSettings, appSettings, refusal, sql } from '@support/database';
import { insert, type Row } from '@support/insert';
import { newKey } from '@support/keys';
import { HIGH_LIMITS } from '@support/limits';
import { expect, test } from '@support/persistence-test';
import { LANE } from '@support/ports';
import { cookieFrom } from '@support/sessions';
import { TcpProxy } from '@support/tcp-proxy';
import { resetWireMock, WIREMOCK } from '@support/wiremock';

const PASSWORD = `a sentence is easier ${randomUUID()}`;
const ROOT = 'root@example.com';
const hashOf = (password: string) => new ScryptPasswordHasher().hash(Password.choose(password));
const sha256 = (content: string) => createHash('sha256').update(content).digest('hex');

// Several APIs on one database, as after a restart or with two instances.
test.describe('Sessions and admins (persistence)', () => {
  let apps: FastifyInstance[];
  let logs: string[];
  let start: (env?: Record<string, string>) => Promise<FastifyInstance>;

  test.beforeEach(async ({ freshDatabase }) => {
    await resetWireMock();
    const { user, password } = appSettings(freshDatabase);
    [apps, logs] = [[], []];
    start = async (env = {}) => {
      const settings = {
        ...HIGH_LIMITS,
        PERSISTENCE: 'postgres',
        DB_PORT: String(LANE.postgres),
        DB_NAME: freshDatabase,
        DB_USER: user,
        DB_PASSWORD: password,
        MANGOPAY_BASE_URL: WIREMOCK,
        IDEMPOTENCY_PURGE_INTERVAL_MS: '100',
      };
      const app = buildApp(loadConfig({ ...settings, ...env }), { write: line => void logs.push(line) });
      apps.push(app);
      await app.ready();
      return app;
    };
  });
  test.afterEach(async () => void (await Promise.all(apps.map(app => app.close()))));

  const signIn = (app: FastifyInstance, email: string, password = PASSWORD) =>
    app.inject({ method: 'POST', url: '/session', payload: { email, password } });
  const signedIn = async (app: FastifyInstance, email: string, password = PASSWORD) => {
    const res = await signIn(app, email, password);
    expect(res.statusCode, res.body).toBe(200);
    return cookieFrom(res.headers['set-cookie']);
  };
  const statusOf = async (app: FastifyInstance, cookie: string) =>
    (await app.inject({ url: '/session', headers: { cookie } })).statusCode;
  const newUser = async (app: FastifyInstance) => {
    const email = `ada.${randomUUID()}@example.com`;
    const payload = { firstName: 'Ada', lastName: 'Lovelace', email, password: PASSWORD };
    const headers = { 'idempotency-key': newKey() };
    const res = await app.inject({ method: 'POST', url: '/accounts', headers, payload });
    expect(res.statusCode, res.body).toBe(201);
    return email;
  };

  test('a session works on the other instance and after a restart; its token is not in the database nor in the logs', async ({
    freshDatabase,
  }) => {
    const [first, second] = [await start(), await start()];
    const cookie = await signedIn(first, await newUser(first));
    expect(await statusOf(second, cookie)).toBe(200);
    expect(await statusOf(await start(), cookie)).toBe(200);
    const token = cookie.slice('session='.length);
    const stored = await sql(adminSettings(freshDatabase), 'SELECT * FROM app.sessions');
    expect(stored).toMatchObject([{ token_hash: sha256(token) }]);
    expect(JSON.stringify([stored, logs])).not.toContain(token);
    expect(JSON.stringify(logs)).not.toContain(sha256(token));

    const out = { method: 'DELETE', url: '/session', headers: { cookie } } as const;
    expect((await second.inject(out)).statusCode).toBe(204);
    expect(await statusOf(first, cookie)).toBe(401);
  });

  test('20 simultaneous attempts on two instances: 10 are compared, 10 get 429; then the right password too', async () => {
    const [first, second] = [await start(), await start()];
    const email = await newUser(first);
    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, i) => signIn(i % 2 ? first : second, email, 'wrong')),
    );
    expect(answers.map(r => r.statusCode).sort()).toEqual([...Array(10).fill(401), ...Array(10).fill(429)]);
    expect((await signIn(second, email)).statusCode).toBe(429);
  });

  test('40 e-mails at once: one row for each compared password, none for a refused call', async ({ freshDatabase }) => {
    const app = await start();
    const answers = await Promise.all(
      Array.from({ length: 40 }, () => signIn(app, `${randomUUID()}@example.com`, 'a guess')),
    );
    const compared = answers.filter(res => res.statusCode === 401).length;
    expect(answers.filter(res => res.statusCode === 429)).toHaveLength(40 - compared);
    expect(compared).toBeLessThan(40);
    const rows = await sql(adminSettings(freshDatabase), 'SELECT count(*)::int AS n FROM app.login_attempts');
    expect(rows).toEqual([{ n: compared }]);
  });

  test('an expired session: 401, and the running API purges it, and the old attempts', async ({ freshDatabase }) => {
    const db = adminSettings(freshDatabase);
    const app = await start();
    const email = await newUser(app);
    const cookie = await signedIn(app, email);
    await signIn(app, email, 'wrong');
    await sql(db, "UPDATE app.sessions SET created_at = now() - interval '1 d', expires_at = now()");
    await sql(db, 'UPDATE app.login_attempts SET expires_at = now()');
    expect(await statusOf(app, cookie)).toBe(401);
    const left =
      'SELECT (SELECT count(*)::int FROM app.sessions) + (SELECT count(*)::int FROM app.login_attempts) AS n';
    await expect.poll(() => sql(db, left)).toEqual([{ n: 0 }]);
  });

  test('an admin removed from ADMIN_ACCOUNTS, or with another hash, loses its sessions at the next start', async () => {
    const hash = await hashOf(PASSWORD);
    const first = await start({ ADMIN_ACCOUNTS: `${ROOT}=${hash}` });
    const cookie = await signedIn(first, ROOT);
    const again = await start({ ADMIN_ACCOUNTS: `${ROOT}=${hash}` });
    expect(await statusOf(again, cookie)).toBe(200);

    const removed = await start();
    expect(await statusOf(first, cookie)).toBe(401); // the old instance too
    expect((await signIn(removed, ROOT)).statusCode).toBe(401);

    const back = await start({ ADMIN_ACCOUNTS: `${ROOT}=${hash}` });
    expect(await statusOf(back, cookie)).toBe(401);
    const beforeChange = await signedIn(back, ROOT);
    const changed = await start({ ADMIN_ACCOUNTS: `${ROOT}=${await hashOf('another sentence')}` });
    expect(await statusOf(changed, beforeChange)).toBe(401);
    expect((await signIn(changed, ROOT)).statusCode).toBe(401);
    expect(await statusOf(changed, await signedIn(changed, ROOT, 'another sentence'))).toBe(200);
  });

  test('two instances that start together store the same admins once', async ({ freshDatabase }) => {
    const env = { ADMIN_ACCOUNTS: `${ROOT}=${await hashOf(PASSWORD)},second@example.com=${await hashOf(PASSWORD)}` };
    await Promise.all([start(env), start(env), start(env)]);
    const admins = await sql(
      adminSettings(freshDatabase),
      'SELECT email, disabled_at FROM app.accounts ORDER BY email',
    );
    expect(admins).toEqual([
      { email: ROOT, disabled_at: null },
      { email: 'second@example.com', disabled_at: null },
    ]);
    expect(logs.join('')).not.toContain('admins not stored yet');
  });

  test('ADMIN_ACCOUNTS has the e-mail of a user: it stays a user, with an error in the logs that names its id only', async () => {
    const first = await start();
    const email = await newUser(first);
    const { accountId } = (await signIn(first, email)).json<{ accountId: string }>();
    const second = await start({ ADMIN_ACCOUNTS: `${email}=${await hashOf('another sentence')}` });
    expect((await signIn(second, email)).json()).toMatchObject({ role: 'user', accountId });
    const error = logs.map(line => JSON.parse(line)).find(line => line.level === 50);
    expect(error).toMatchObject({ accountId, msg: expect.stringContaining('stays a user') });
    expect(logs.join('')).not.toContain(email);
  });

  test('PostgreSQL down when the API starts: it starts, 503 to sign in; a removed admin is out once PostgreSQL is back', async () => {
    const first = await start({ ADMIN_ACCOUNTS: `${ROOT}=${await hashOf(PASSWORD)}` });
    const cookie = await signedIn(first, ROOT);
    const proxy = new TcpProxy(LANE.postgres);
    const port = await proxy.start();
    proxy.down();
    const second = await start({ DB_PORT: String(port), DB_CONNECT_TIMEOUT_MS: '300' });
    expect(logs.join('')).toContain('admins not stored yet');
    expect((await signIn(second, ROOT)).statusCode).toBe(503);
    expect(await statusOf(second, cookie)).toBe(503);
    proxy.mode = 'up';
    expect(await statusOf(second, cookie)).toBe(401);
    expect((await signIn(second, ROOT)).statusCode).toBe(401);
    await second.close();
    await proxy.stop();
  });
});

test.describe('Constraints and rights of the sessions (persistence)', () => {
  const hash = () => randomBytes(32).toString('hex');
  const write = (database: string, table: string, row: Row) => {
    const { statement, values } = insert(table, row);
    return refusal(appSettings(database), statement, values);
  };
  const newAdmin = async (database: string, changes: Row = {}) => {
    const unique = randomBytes(6).toString('hex');
    const row = {
      id: `acc_${unique}`,
      email: `${unique}@example.com`,
      password_hash: `scrypt:16384:8:5:${'A'.repeat(22)}:${'A'.repeat(43)}`,
      role: 'admin',
      created_at: new Date(),
      ...changes,
    };
    return { row, refused: await write(database, 'accounts', row) };
  };
  const session = (account_id: string, changes: Row = {}): Row => ({
    token_hash: hash(),
    account_id,
    created_at: new Date('2026-12-25T10:00:00Z'),
    expires_at: new Date('2026-12-25T18:00:00Z'),
    ...changes,
  });
  const attempt = (changes: Row = {}): Row => ({ email_hash: hash(), attempts: 1, expires_at: new Date(), ...changes });

  test('valid rows are accepted, a disabled admin too', async ({ database }) => {
    const { row, refused } = await newAdmin(database, { disabled_at: new Date() });
    expect(refused).toBeUndefined();
    expect(await write(database, 'sessions', session(row.id))).toBeUndefined();
    expect(await write(database, 'login_attempts', attempt())).toBeUndefined();
  });

  test('a user cannot be disabled', async ({ database }) => {
    const { refused } = await newAdmin(database, {
      role: 'user',
      disabled_at: new Date(),
      payer_id: 'usr_unknown00000',
    });
    expect(refused).toEqual({ code: '23514', constraint: 'chk_accounts_disabled_at' });
  });

  for (const [what, changes, constraint] of [
    ['a token in clear', { token_hash: 'A'.repeat(43) }, 'chk_sessions_token_hash'],
    ['an end before the start', { expires_at: new Date('2026-12-25T10:00:00Z') }, 'chk_sessions_expires_at'],
  ] as const) {
    test(`sessions refuses ${what}`, async ({ database }) => {
      const { row } = await newAdmin(database);
      expect(await write(database, 'sessions', session(row.id, changes))).toEqual({ code: '23514', constraint });
    });
  }

  test('sessions refuses the same token twice, and an unknown account', async ({ database }) => {
    const { row } = await newAdmin(database);
    const first = session(row.id);
    await write(database, 'sessions', first);
    expect(await write(database, 'sessions', first)).toEqual({ code: '23505', constraint: 'pk_sessions' });
    const unknown = await write(database, 'sessions', session('acc_unknown00000'));
    expect(unknown).toEqual({ code: '23503', constraint: 'fk_sessions_account_id' });
  });

  for (const [what, changes, constraint] of [
    ['an e-mail in clear', { email_hash: 'ada@example.com' }, 'chk_login_attempts_email_hash'],
    ['0 attempts', { attempts: 0 }, 'chk_login_attempts_attempts'],
  ] as const) {
    test(`login_attempts refuses ${what}`, async ({ database }) => {
      expect(await write(database, 'login_attempts', attempt(changes))).toEqual({ code: '23514', constraint });
    });
  }

  test('login_attempts has one row for each e-mail', async ({ database }) => {
    const first = attempt();
    await write(database, 'login_attempts', first);
    expect(await write(database, 'login_attempts', first)).toEqual({ code: '23505', constraint: 'pk_login_attempts' });
  });

  for (const statement of [
    "UPDATE app.accounts SET email = 'x@example.com'",
    "UPDATE app.accounts SET role = 'admin'",
    'UPDATE app.accounts SET payer_id = NULL',
    'UPDATE app.sessions SET expires_at = now()',
  ]) {
    test(`role app is refused: ${statement}`, async ({ database }) => {
      expect((await refusal(appSettings(database), statement))?.code).toBe('42501');
    });
  }
});
