import { EventRefused } from '@ledger-worker/application/ports/ledger-repository';
import type { LedgerEntry } from '@ledger-worker/domain/ledger';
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
ledgerRepositorySuite(test, 'PostgreSQL', () => ledger, entriesOf);

test.describe('Ledger storage failures (persistence)', () => {
  test('a refused entry leaves no event: both are written or none, and no retry is asked', async () => {
    const event = aProcessedEvent();
    const impossible = { ...aCredit(event.eventId), amountCents: 0 };
    await expect(ledger.record(event, impossible)).rejects.toThrow(
      new EventRefused('SQLSTATE 23514, chk_ledger_entries_amount_cents'),
    );
    expect(await ledger.list(event.resourceId)).toEqual([]);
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
