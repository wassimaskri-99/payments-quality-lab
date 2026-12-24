import { readFileSync } from 'node:fs';
import { Email, PersonName } from '@payments-api/domain/payer/value-objects';
import { Money, PayinId } from '@payments-api/domain/payin/value-objects';
import { eventIdOf } from '@payments-api/domain/payment-event/payment-event';
import { type Connection, ledgerMigratorSettings, migratorSettings, type Service, sql } from '@support/database';
import { eventSchemaErrors } from '@support/events';
import { expect, test } from '@support/persistence-test';

// scripts/db/seed: the fake payments must be ones the services could have written themselves.
const read = (name: string) => readFileSync(`scripts/db/seed/${name}.sql`, 'utf8');
const seed = (service: Service, target: Connection) => sql(target, `BEGIN;${read('scenarios')}${read(service)};COMMIT`);

const TOTALS = 'SELECT currency, sum(amount_cents)::int AS cents, count(*)::int AS payins';

test('the credits of the ledger are the succeeded pay-ins of the API, currency by currency', async ({
  freshDatabase,
  freshLedger,
}) => {
  const [payments, ledger] = [migratorSettings(freshDatabase), ledgerMigratorSettings(freshLedger)];
  await seed('payments', payments);
  await seed('ledger', ledger);
  const paid = await sql(payments, `${TOTALS} FROM app.payins WHERE status = 'SUCCEEDED' GROUP BY 1 ORDER BY 1`);
  expect(paid).toHaveLength(2);
  expect(await sql(ledger, `${TOTALS} FROM app.ledger_entries GROUP BY 1 ORDER BY 1`)).toEqual(paid);
});

test('a second run changes nothing', async ({ freshDatabase, freshLedger }) => {
  const [payments, ledger] = [migratorSettings(freshDatabase), ledgerMigratorSettings(freshLedger)];
  const rows = async () => [
    ...(await sql(
      payments,
      `SELECT (SELECT count(*) FROM app.payers) AS payers, (SELECT count(*) FROM app.payins) AS payins,
              (SELECT count(*) FROM app.payin_status_history) AS history, (SELECT count(*) FROM app.outbox) AS outbox,
              (SELECT count(*) FROM app.webhook_receipts) AS receipts`,
    )),
    ...(await sql(
      ledger,
      `SELECT (SELECT count(*) FROM app.processed_events) AS events, (SELECT count(*) FROM app.ledger_entries) AS entries`,
    )),
  ];
  const seedBoth = () => Promise.all([seed('payments', payments), seed('ledger', ledger)]);
  await seedBoth();
  const first = await rows();
  expect(first[0]).toMatchObject({ payers: '8', payins: '12', history: '23', outbox: '24', receipts: '24' });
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
    expect(payload.eventId).toBe(eventIdOf({ eventType, resourceId, unixDate: Date.parse(occurredAt) / 1000 }));
  }
});
