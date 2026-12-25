import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { DeadLetterPublisher, IncomingMessage } from '@ledger-worker/application/ports/ports';
import { ProcessPaymentEvent } from '@ledger-worker/application/use-cases/process-payment-event';
import { EventRefused } from '@ledger-worker/application/ports/ledger-repository';
import { entryFor, type PaymentEventFact } from '@ledger-worker/domain/ledger';
import { AjvEventValidator } from '@ledger-worker/infrastructure/ajv-event-validator';
import { InMemoryLedgerRepository } from '@ledger-worker/infrastructure/persistence/in-memory-ledger-repository';

const schema = JSON.parse(readFileSync('contracts/events/payment-event.schema.json', 'utf8')) as object;
const event = {
  eventId: 'evt_0123456789abcdef01234567',
  type: 'PAYIN_NORMAL_SUCCEEDED',
  resourceId: 'payin_1',
  occurredAt: '2025-12-17T14:00:00.000Z',
  receivedAt: '2025-12-17T14:00:01.000Z',
  source: 'mangopay-webhook',
};
const message = (value: unknown, key = 'payin_1', offset = '0'): IncomingMessage => ({
  key,
  value: typeof value === 'string' ? value : JSON.stringify(value),
  partition: 0,
  offset,
});

class FakeDeadLetters implements DeadLetterPublisher {
  readonly sent: { message: IncomingMessage; reason: string }[] = [];
  send(message: IncomingMessage, reason: string) {
    this.sent.push({ message, reason });
    return Promise.resolve();
  }
}

function setup() {
  const ledger = new InMemoryLedgerRepository();
  const dlq = new FakeDeadLetters();
  return { ledger, dlq, useCase: new ProcessPaymentEvent(ledger, new AjvEventValidator(schema), dlq) };
}

test.describe('ledger-worker ProcessPaymentEvent (unit)', () => {
  test('records a valid event with its position', async () => {
    const { ledger, useCase } = setup();
    expect(await useCase.execute(message(event))).toEqual({ action: 'recorded' });
    expect(await ledger.list('payin_1')).toEqual([
      {
        eventId: event.eventId,
        type: event.type,
        resourceId: 'payin_1',
        occurredAt: new Date(event.occurredAt),
        partition: 0,
        offset: '0',
      },
    ]);
  });

  test('the same eventId twice is recorded once', async () => {
    const { useCase } = setup();
    await useCase.execute(message(event, 'payin_1', '0'));
    expect(await useCase.execute(message(event, 'payin_1', '1'))).toEqual({ action: 'duplicate' });
    await useCase.execute(message(event, 'payin_1', '2'));
    expect(useCase.stats).toEqual({ processed: 1, duplicates: 2, deadLettered: 0 });
  });

  test('a second event that credits the same pay-in is processed without a second credit', async () => {
    const { ledger, useCase } = setup();
    const payin = { payinId: 'pay_0123456789ab', status: 'SUCCEEDED', amount: { value: 2500, currency: 'EUR' } };
    const second = { ...event, eventId: 'evt_89abcdef0123456701234567', payin };
    expect(await useCase.execute(message({ ...event, payin }))).toEqual({ action: 'recorded' });
    expect(await useCase.execute(message(second, 'payin_1', '1'))).toEqual({ action: 'already-credited' });
    expect(ledger.entries.map(e => e.eventId)).toEqual([event.eventId]);
    expect(useCase.stats).toEqual({ processed: 2, duplicates: 0, deadLettered: 0 });
  });

  for (const [label, msg, reason] of [
    ['invalid JSON', message('{"not": "json"'), /invalid JSON/],
    ['missing field', message({ ...event, eventId: undefined }), /eventId/],
    ['unknown field', message({ ...event, amount: 10 }), /additional properties/],
    ['bad eventId format', message({ ...event, eventId: 'evt_X' }), /pattern/],
    ['leap second, unknown to Date', message({ ...event, occurredAt: '2016-12-31T23:59:60Z' }), /not a usable date/],
    ['key different from resourceId', message(event, 'payin_2'), /key must equal resourceId/],
  ] as const) {
    test(`${label} goes to the DLQ with the reason, nothing recorded`, async () => {
      const { ledger, dlq, useCase } = setup();
      const outcome = await useCase.execute(msg);
      expect(outcome.action).toBe('dead-lettered');
      expect(dlq.sent).toHaveLength(1);
      expect(dlq.sent[0]?.reason).toMatch(reason);
      expect(await ledger.list()).toHaveLength(0);
      expect(useCase.stats.deadLettered).toBe(1);
    });
  }

  test('a message without value (Kafka tombstone) goes to the DLQ as invalid JSON', async () => {
    const { ledger, dlq, useCase } = setup();
    const tombstone: IncomingMessage = { key: 'payin_1', value: undefined, partition: 0, offset: '0' };
    expect(await useCase.execute(tombstone)).toEqual({ action: 'dead-lettered', reason: 'invalid JSON' });
    expect(dlq.sent).toEqual([{ message: tombstone, reason: 'invalid JSON' }]);
    expect(await ledger.list()).toHaveLength(0);
  });

  test('the ledger lists the entries of one resource, or all of them', async () => {
    const { ledger, useCase } = setup();
    const other = { ...event, eventId: 'evt_fedcba9876543210fedcba98', resourceId: 'payin_2' };
    await useCase.execute(message(event, 'payin_1', '0'));
    await useCase.execute(message(other, 'payin_2', '1'));
    expect((await ledger.list('payin_2')).map(e => e.eventId)).toEqual([other.eventId]);
    expect(await ledger.list('payin_unknown')).toEqual([]);
    expect((await ledger.list()).map(e => e.resourceId)).toEqual(['payin_1', 'payin_2']);
  });

  const payin = { payinId: 'pay_0123456789ab', status: 'SUCCEEDED', amount: { value: 2500, currency: 'EUR' } };

  test('a succeeded pay-in is recorded with its credit', async () => {
    const { ledger, useCase } = setup();
    expect(await useCase.execute(message({ ...event, payin }))).toEqual({ action: 'recorded' });
    expect(ledger.entries).toEqual([
      { eventId: event.eventId, payinId: payin.payinId, amountCents: 2500, currency: 'EUR', direction: 'credit' },
    ]);
  });

  test('an event the storage refuses for good goes to the DLQ: the partition is not blocked', async () => {
    const { ledger, dlq, useCase } = setup();
    ledger.record = () => Promise.reject(new EventRefused('SQLSTATE 22021'));
    const reason = 'refused by the ledger storage (SQLSTATE 22021)';
    expect(new EventRefused('x').name).toBe('EventRefused'); // what a log shows
    expect(await useCase.execute(message(event))).toEqual({ action: 'dead-lettered', reason });
    expect(dlq.sent.map(d => d.reason)).toEqual([reason]);
    expect(useCase.stats).toEqual({ processed: 0, duplicates: 0, deadLettered: 1 });
  });

  test('storage down: the error goes up so that Kafka gives the message again, nothing in the DLQ', async () => {
    const { ledger, dlq, useCase } = setup();
    ledger.record = () => Promise.reject(new Error('storage down'));
    await expect(useCase.execute(message(event))).rejects.toThrow('storage down');
    expect(dlq.sent).toEqual([]);
    expect(useCase.stats).toEqual({ processed: 0, duplicates: 0, deadLettered: 0 });
  });
});

test.describe('entryFor (unit): which events move money', () => {
  const fact = (type: string, status?: 'CREATED' | 'SUCCEEDED' | 'FAILED'): PaymentEventFact => ({
    eventId: event.eventId,
    type,
    resourceId: 'payin_1',
    occurredAt: new Date(event.occurredAt),
    ...(status ? { payin: { payinId: 'pay_0123456789ab', status, amount: { value: 1, currency: 'GBP' } } } : {}),
  });

  test('a succeeded pay-in: credit of its amount', () => {
    expect(entryFor(fact('PAYIN_NORMAL_SUCCEEDED', 'SUCCEEDED'))).toEqual({
      eventId: event.eventId,
      payinId: 'pay_0123456789ab',
      amountCents: 1,
      currency: 'GBP',
      direction: 'credit',
    });
  });

  for (const [what, type, status] of [
    ['no pay-in known', 'PAYIN_NORMAL_SUCCEEDED', undefined],
    ['a pay-in not confirmed', 'PAYIN_NORMAL_SUCCEEDED', 'CREATED'],
    ['a failed pay-in', 'PAYIN_NORMAL_FAILED', 'FAILED'],
    ['another event on a succeeded pay-in', 'PAYIN_REFUND_SUCCEEDED', 'SUCCEEDED'],
  ] as const) {
    test(`${what}: no entry`, () => {
      expect(entryFor(fact(type, status))).toBeUndefined();
    });
  }
});
