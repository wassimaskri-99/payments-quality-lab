import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Password } from '@payments-api/domain/account/value-objects';
import { Email, PersonName } from '@payments-api/domain/payer/value-objects';
import { Money, PayinId } from '@payments-api/domain/payin/value-objects';
import { eventIdOf, readRefundEvent } from '@payments-api/domain/payment-event/payment-event';
import { RefundId } from '@payments-api/domain/refund/refund';
import { toMessage } from '@payments-api/infrastructure/messaging/payment-event.message';
import { PostgresDatabase } from '@payments-api/infrastructure/persistence/postgres/postgres-database';
import { PostgresUnitOfWork } from '@payments-api/infrastructure/persistence/postgres/postgres-unit-of-work';
import { ScryptPasswordHasher } from '@payments-api/infrastructure/security/scrypt-password-hasher';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import {
  appSettings,
  type Connection,
  ledgerMigratorSettings,
  migratorSettings,
  poolSettings,
  type Service,
  sql,
} from '@support/database';
import { eventSchemaErrors } from '@support/events';
import { expect, test } from '@support/persistence-test';
import { LANE } from '@support/ports';

// scripts/db/seed: the fake payments must be ones the services could have written themselves.
const read = (name: string) => readFileSync(`scripts/db/seed/${name}.sql`, 'utf8');
/** As scripts/db/seed.sh does; `demoHash` = the one of DEMO_PASSWORD. */
const seed = (service: Service, target: Connection, demoHash = '') => {
  const settings = `SELECT set_config('seed.demo_hash', '${demoHash}', false);`;
  const files = service === 'payments' ? ['scenarios', 'payments', 'accounts'] : ['scenarios', service];
  return sql(target, `BEGIN;${settings}${files.map(read).join('')};COMMIT`);
};

const TOTALS = 'SELECT currency, sum(amount_cents)::int AS cents, count(*)::int AS payins';

test('the credits of the ledger are the succeeded pay-ins of the API, currency by currency; its debits are the refunds', async ({
  freshDatabase,
  freshLedger,
}) => {
  const [payments, ledger] = [migratorSettings(freshDatabase), ledgerMigratorSettings(freshLedger)];
  await seed('payments', payments);
  await seed('ledger', ledger);
  const paid = await sql(payments, `${TOTALS} FROM app.payins WHERE status = 'SUCCEEDED' GROUP BY 1 ORDER BY 1`);
  expect(paid).toHaveLength(2);
  expect(
    await sql(ledger, `${TOTALS} FROM app.ledger_entries WHERE direction = 'credit' GROUP BY 1 ORDER BY 1`),
  ).toEqual(paid);
  const refunded = 'payin_id, currency, amount_cents::int AS cents';
  const given = await sql(payments, `SELECT id AS refund_id, ${refunded} FROM app.refunds WHERE status = 'SUCCEEDED'`);
  expect(given).toHaveLength(1);
  const debits = `SELECT refund_id, ${refunded} FROM app.ledger_entries WHERE direction = 'debit'`;
  expect(await sql(ledger, debits)).toEqual(given);
  // each entry has its two postings: the commit checks that they are balanced, this one that none is missing
  const [count] = await sql(
    ledger,
    'SELECT (SELECT 2 * count(*) FROM app.ledger_entries) = count(*) AS complete FROM app.ledger_postings',
  );
  expect(count).toEqual({ complete: true });
});

test('a second run changes nothing', async ({ freshDatabase, freshLedger }) => {
  const [payments, ledger] = [migratorSettings(freshDatabase), ledgerMigratorSettings(freshLedger)];
  const rows = async () => [
    ...(await sql(
      payments,
      `SELECT (SELECT count(*) FROM app.payers) AS payers, (SELECT count(*) FROM app.payins) AS payins,
              (SELECT count(*) FROM app.payin_status_history) AS history, (SELECT count(*) FROM app.outbox) AS outbox,
              (SELECT count(*) FROM app.webhook_receipts) AS receipts, (SELECT count(*) FROM app.refunds) AS refunds,
              (SELECT count(*) FROM app.accounts) AS accounts`,
    )),
    ...(await sql(
      ledger,
      `SELECT (SELECT count(*) FROM app.processed_events) AS events, (SELECT count(*) FROM app.ledger_entries) AS entries,
              (SELECT count(*) FROM app.ledger_postings) AS postings`,
    )),
  ];
  const seedBoth = () => Promise.all([seed('payments', payments), seed('ledger', ledger)]);
  await seedBoth();
  const first = await rows();
  expect(first[0]).toMatchObject({
    payers: '8',
    payins: '12',
    history: '23',
    outbox: '25',
    receipts: '24',
    refunds: '1',
    accounts: '1',
  });
  await seedBoth();
  expect(await rows()).toEqual(first);
});

test('payers, pay-ins and events follow the rules of the domain and of the event contract', async ({
  freshDatabase,
}) => {
  const payments = migratorSettings(freshDatabase);
  await seed('payments', payments);
  for (const row of await sql(payments, 'SELECT first_name, last_name, email FROM app.payers')) {
    PersonName.parse(row['first_name'] as string, 'firstName');
    PersonName.parse(row['last_name'] as string, 'lastName');
    Email.parse(row['email'] as string);
  }
  for (const row of await sql(payments, 'SELECT id, amount_cents::int AS cents, currency FROM app.payins')) {
    PayinId.parse(row['id'] as string);
    Money.create(row['cents'] as number, row['currency'] as string);
  }
  interface Payload {
    readonly eventId: string;
    readonly type: string;
    readonly resourceId: string;
    readonly occurredAt: string;
  }
  for (const { payload } of await sql<{ payload: Payload }>(payments, 'SELECT payload FROM app.outbox')) {
    expect(eventSchemaErrors(payload)).toEqual([]);
    const { type: eventType, resourceId, occurredAt } = payload;
    if (eventType === 'PAYIN_REFUND_SUCCEEDED') continue; // read by the API itself: checked below
    expect(payload.eventId).toBe(eventIdOf({ eventType, resourceId, unixDate: Date.parse(occurredAt) / 1000 }));
  }
});

test('the refund is one the API could have made: rows it can read, and the event it would have written', async ({
  freshDatabase,
}) => {
  await seed('payments', migratorSettings(freshDatabase));
  const db = new PostgresDatabase(poolSettings(freshDatabase), () => undefined);
  const found = await new PostgresUnitOfWork(db).run(async ({ refunds, payins }) => {
    const refund = await refunds.findById(RefundId.parse('ref_seed00000001'));
    return { refund: refund!, payin: (await payins.findById(refund!.payinId))! };
  });
  await db.close();
  const { refund, payin } = found;
  const event = readRefundEvent({ ...refund, providerRefundId: refund.providerRefundId! }, payin);
  const target = migratorSettings(freshDatabase);
  const type = "event_type = 'PAYIN_REFUND_SUCCEEDED'";
  expect(await sql(target, `SELECT payload FROM app.outbox WHERE ${type}`)).toEqual([{ payload: toMessage(event) }]);
});

test('with DEMO_PASSWORD, each of the 8 payers can sign in; the admin of the refund never can', async ({
  freshDatabase,
}) => {
  const password = `demo ${randomUUID()}`;
  const target = migratorSettings(freshDatabase);
  await seed('payments', target);
  await seed('payments', target, await new ScryptPasswordHasher().hash(Password.choose(password))); // a second run adds them
  const { user, password: dbPassword } = appSettings(freshDatabase);
  const database = { DB_PORT: String(LANE.postgres), DB_NAME: freshDatabase, DB_USER: user, DB_PASSWORD: dbPassword };
  const app = buildApp(loadConfig({ PERSISTENCE: 'postgres', ...database, LOG: 'off' }));
  const signIn = (email: string) => app.inject({ method: 'POST', url: '/session', payload: { email, password } });
  const payers = await sql<{ id: string; email: string }>(target, 'SELECT id, email FROM app.payers');
  expect(payers).toHaveLength(8);
  for (const { id, email } of payers) {
    const res = await signIn(email);
    expect([res.statusCode, res.json().payerId]).toEqual([200, id]);
  }
  expect((await signIn('demo.admin@example.com')).statusCode).toBe(401);
  await app.close();
});
