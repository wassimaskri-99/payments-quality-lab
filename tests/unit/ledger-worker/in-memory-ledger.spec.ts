import { test, expect } from '@playwright/test';
import { MAX_LISTED } from '@ledger-worker/application/ports/ledger-repository';
import { InMemoryLedgerRepository } from '@ledger-worker/infrastructure/persistence/in-memory-ledger-repository';
import { aProcessedEvent, ledgerRepositorySuite } from '@support/suites/ledger-repository.suite';

const ledger = new InMemoryLedgerRepository();
ledgerRepositorySuite(
  test,
  'memory',
  () => ledger,
  eventId => Promise.resolve(ledger.entries.filter(e => e.eventId === eventId)),
  eventId =>
    Promise.resolve(
      ledger.postings
        .filter(p => p.eventId === eventId)
        .map(({ account, direction, amountCents, currency }) => ({ account, direction, amountCents, currency }))
        .sort((a, b) => a.account.localeCompare(b.account)),
    ),
);

test('the in-memory ledger lists the latest events only', async () => {
  const full = new InMemoryLedgerRepository();
  const events = Array.from({ length: MAX_LISTED + 1 }, () => aProcessedEvent());
  for (const event of events) await full.record(event, undefined);
  expect(await full.list()).toEqual(events.slice(1));
});
