import { randomBytes } from 'node:crypto';
import { expect, type test as baseTest } from '@playwright/test';
import type { LedgerRepository, ProcessedEvent } from '@ledger-worker/application/ports/ledger-repository';
import type { LedgerEntry } from '@ledger-worker/domain/ledger';
import { newResourceId } from '../events';

export const aProcessedEvent = (changes: Partial<ProcessedEvent> = {}): ProcessedEvent => ({
  eventId: `evt_${randomBytes(12).toString('hex')}`,
  type: 'PAYIN_NORMAL_SUCCEEDED',
  resourceId: newResourceId(),
  occurredAt: new Date('2026-12-18T10:00:00.000Z'),
  partition: 2,
  offset: '9007199254740993', // larger than a JavaScript integer: must stay a string
  ...changes,
});
export const aCredit = (eventId: string): LedgerEntry => ({
  eventId,
  payinId: `pay_${randomBytes(6).toString('hex')}`,
  amountCents: 2500,
  currency: 'EUR',
  direction: 'credit',
});

export const aDebit = (eventId: string): LedgerEntry => ({
  ...aCredit(eventId),
  refundId: `ref_${randomBytes(6).toString('hex')}`,
  amountCents: 1000,
  direction: 'debit',
});

// One suite for the port LedgerRepository, against memory (unit) and PostgreSQL (persistence).
export function ledgerRepositorySuite(
  test: typeof baseTest,
  adapter: string,
  ledger: () => LedgerRepository,
  entriesOf: (eventId: string) => Promise<LedgerEntry[]>,
) {
  test.describe(`LedgerRepository contract — ${adapter}`, () => {
    test('an event without an amount is stored, without a ledger entry', async () => {
      const event = aProcessedEvent();
      expect(await ledger().record(event, undefined)).toBe('recorded');
      expect(await ledger().list(event.resourceId)).toEqual([event]);
      expect(await entriesOf(event.eventId)).toEqual([]);
    });

    test('an event that made a credit is listed with its amount', async () => {
      const event = aProcessedEvent();
      await ledger().record(event, aCredit(event.eventId));
      expect(await ledger().list(event.resourceId)).toEqual([
        { ...event, amount: { value: 2500, currency: 'EUR' }, direction: 'credit' },
      ]);
    });

    test('a debit is stored with its refund, and listed as one', async () => {
      const event = aProcessedEvent({ type: 'PAYIN_REFUND_SUCCEEDED' });
      const debit = aDebit(event.eventId);
      expect(await ledger().record(event, debit)).toBe('recorded');
      expect(await entriesOf(event.eventId)).toEqual([debit]);
      const amount = { value: 1000, currency: 'EUR' };
      expect(await ledger().list(event.resourceId)).toEqual([{ ...event, amount, direction: 'debit' }]);
    });

    test('three different events for one refund, at once: all stored, one debit', async () => {
      const events = [aProcessedEvent(), aProcessedEvent(), aProcessedEvent()];
      const debit = aDebit(events[0]!.eventId);
      const outcomes = await Promise.all(events.map(e => ledger().record(e, { ...debit, eventId: e.eventId })));
      expect([...outcomes].sort()).toEqual(['already-debited', 'already-debited', 'recorded']);
      const entries = await Promise.all(events.map(e => entriesOf(e.eventId)));
      expect(entries.flat()).toHaveLength(1);
    });

    test('several refunds of one pay-in, before its credit: all are stored', async () => {
      const [a, b, c] = [aProcessedEvent(), aProcessedEvent(), aProcessedEvent()];
      const first = aDebit(a.eventId);
      const { payinId } = first;
      expect(await ledger().record(a, first)).toBe('recorded');
      expect(await ledger().record(b, { ...aDebit(b.eventId), payinId })).toBe('recorded');
      expect(await ledger().record(c, { ...aCredit(c.eventId), payinId })).toBe('recorded');
    });

    test('totals: credits and debits of each currency', async () => {
      const gbp = async () => (await ledger().totals()).find(t => t.currency === 'GBP') ?? { credits: 0, debits: 0 };
      const before = await gbp();
      const [a, b] = [aProcessedEvent(), aProcessedEvent()];
      await ledger().record(a, { ...aCredit(a.eventId), currency: 'GBP' });
      await ledger().record(b, { ...aDebit(b.eventId), currency: 'GBP' });
      expect(await gbp()).toEqual({ currency: 'GBP', credits: before.credits + 2500, debits: before.debits + 1000 });
      const currencies = (await ledger().totals()).map(t => t.currency);
      expect(currencies).toEqual([...new Set(currencies)].sort());
    });

    test('an event with a credit is stored with its entry', async () => {
      const event = aProcessedEvent();
      const credit = aCredit(event.eventId);
      expect(await ledger().record(event, credit)).toBe('recorded');
      expect(await entriesOf(event.eventId)).toEqual([credit]);
    });

    test('the same event 10 times at once is stored once, with one credit', async () => {
      const event = aProcessedEvent();
      const credit = aCredit(event.eventId);
      const outcomes = await Promise.all(Array.from({ length: 10 }, () => ledger().record(event, credit)));
      expect(outcomes.filter(o => o === 'recorded')).toHaveLength(1);
      expect(await ledger().list(event.resourceId)).toHaveLength(1);
      expect(await entriesOf(event.eventId)).toHaveLength(1);
    });

    test('two different events that credit the same pay-in, at once: both are stored, one credit', async () => {
      const [a, b] = [aProcessedEvent(), aProcessedEvent()];
      const credit = aCredit(a.eventId);
      const outcomes = await Promise.all([
        ledger().record(a, credit),
        ledger().record(b, { ...credit, eventId: b.eventId }),
      ]);
      expect([...outcomes].sort()).toEqual(['already-credited', 'recorded']);
      expect(await ledger().list(a.resourceId)).toMatchObject([a]);
      expect(await ledger().list(b.resourceId)).toMatchObject([b]);
      expect([...(await entriesOf(a.eventId)), ...(await entriesOf(b.eventId))]).toHaveLength(1);
      // read again by Kafka: duplicates, still one credit
      expect(await ledger().record(b, { ...credit, eventId: b.eventId })).toBe('duplicate');
    });

    test('events are listed in the order they were stored, for one resource or for all', async () => {
      const first = aProcessedEvent();
      const second = aProcessedEvent({ resourceId: first.resourceId });
      const other = aProcessedEvent();
      for (const event of [first, other, second]) await ledger().record(event, undefined);
      expect(await ledger().list(first.resourceId)).toEqual([first, second]);
      expect((await ledger().list()).slice(-3)).toEqual([first, other, second]);
      expect(await ledger().list('unknown')).toEqual([]);
    });
  });
}
