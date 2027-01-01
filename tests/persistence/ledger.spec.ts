import { EventRefused } from '@ledger-worker/application/ports/ledger-repository';
import type { LedgerEntry, Posting } from '@ledger-worker/domain/ledger';
import { PostgresLedgerRepository } from '@ledger-worker/infrastructure/persistence/postgres/postgres-ledger-repository';
import { adminSettings, ledgerAppSettings, sql } from '@support/database';
import { expect, test } from '@support/persistence-test';
import { aCredit, aProcessedEvent, ledgerRepositorySuite } from '@support/suites/ledger-repository.suite';

let ledger: PostgresLedgerRepository;
let databaseName: string;
test.beforeAll(({ ledgerDatabase }) => {
  databaseName = ledgerDatabase;
  ledger = new PostgresLedgerRepository({ ...ledgerAppSettings(ledgerDatabase), timeoutMs: 5000 }, () => undefined);
});
test.afterAll(() => ledger.close());

const entriesOf = (eventId: string) =>
  sql<LedgerEntry & { refundId: string | null }>(
    adminSettings(databaseName),
    `SELECT event_id AS "eventId", payin_id AS "payinId", refund_id AS "refundId", amount_cents::int AS "amountCents",
            currency, direction
     FROM app.ledger_entries WHERE event_id = $1`,
    [eventId],
  ).then(rows => rows.map(({ refundId, ...entry }) => (refundId === null ? entry : { ...entry, refundId })));
const storedPostings = (eventId: string) =>
  sql<Posting>(
    adminSettings(databaseName),
    `SELECT account, p.direction, p.amount_cents::int AS "amountCents", p.currency
     FROM app.ledger_postings p JOIN app.ledger_entries e ON e.id = p.entry_id WHERE event_id = $1 ORDER BY account`,
    [eventId],
  );
ledgerRepositorySuite(test, 'PostgreSQL', () => ledger, entriesOf, storedPostings);

test.describe('Ledger storage failures (persistence)', () => {
  test('a refused entry leaves no event: both are written or none, and no retry is asked', async () => {
    const event = aProcessedEvent();
    const impossible = { ...aCredit(event.eventId), amountCents: 0 };
    await expect(ledger.record(event, impossible)).rejects.toThrow(
      new EventRefused('SQLSTATE 23514, chk_ledger_entries_amount_cents'),
    );
    expect(await ledger.list(event.resourceId)).toEqual([]);
  });

  test('an entry whose postings are lost is refused at the commit, for good: no event is left', async ({
    freshLedger,
  }) => {
    // a defect that no error shows: the postings are dropped in silence
    await sql(
      adminSettings(freshLedger),
      `CREATE FUNCTION app.lose() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END';
       CREATE TRIGGER lose BEFORE INSERT ON app.ledger_postings FOR EACH ROW EXECUTE FUNCTION app.lose()`,
    );
    const broken = new PostgresLedgerRepository(
      { ...ledgerAppSettings(freshLedger), timeoutMs: 5000 },
      () => undefined,
    );
    const event = aProcessedEvent();
    await expect(broken.record(event, aCredit(event.eventId))).rejects.toThrow(
      new EventRefused('SQLSTATE 23514, chk_ledger_entries_balanced'),
    );
    expect(await broken.list()).toEqual([]);
    await broken.close();
  });

  test('U+0000 is refused for good, without repeating the value', async () => {
    const error = await ledger.record(aProcessedEvent({ resourceId: 'secret\0' }), undefined).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EventRefused);
    expect((error as Error).message).toBe('refused by the ledger storage (SQLSTATE 22021)');
  });

  test('an unreachable database is temporary: not EventRefused', async () => {
    const down = new PostgresLedgerRepository(
      { ...ledgerAppSettings(databaseName), port: 1, timeoutMs: 300 },
      () => undefined,
    );
    const error = await down.record(aProcessedEvent(), undefined).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(EventRefused);
    expect((error as Error).message).toBe('ledger storage unavailable (ECONNREFUSED)');
    await down.close();
  });
});
