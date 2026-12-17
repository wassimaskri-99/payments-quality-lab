import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { DeadLetterPublisher, IncomingMessage } from '@ledger-worker/application/ports/ports';
import { ProcessPaymentEvent } from '@ledger-worker/application/use-cases/process-payment-event';
import { Ledger } from '@ledger-worker/domain/ledger';
import { AjvEventValidator } from '@ledger-worker/infrastructure/ajv-event-validator';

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
  const ledger = new Ledger();
  const dlq = new FakeDeadLetters();
  return { ledger, dlq, useCase: new ProcessPaymentEvent(ledger, new AjvEventValidator(schema), dlq) };
}

test.describe('ledger-worker ProcessPaymentEvent (unit)', () => {
  test('records a valid event with its position', async () => {
    const { ledger, useCase } = setup();
    expect(await useCase.execute(message(event))).toEqual({ action: 'recorded' });
    expect(ledger.list('payin_1')).toEqual([
      {
        eventId: event.eventId,
        type: event.type,
        resourceId: 'payin_1',
        occurredAt: event.occurredAt,
        partition: 0,
        offset: '0',
      },
    ]);
  });

  test('the same eventId twice is recorded once', async () => {
    const { ledger, useCase } = setup();
    await useCase.execute(message(event, 'payin_1', '0'));
    expect(await useCase.execute(message(event, 'payin_1', '1'))).toEqual({ action: 'duplicate' });
    expect(ledger.stats).toEqual({ processed: 1, duplicates: 1, deadLettered: 0 });
  });

  for (const [label, msg, reason] of [
    ['invalid JSON', message('{"not": "json"'), /invalid JSON/],
    ['missing field', message({ ...event, eventId: undefined }), /eventId/],
    ['unknown field', message({ ...event, amount: 10 }), /additional properties/],
    ['bad eventId format', message({ ...event, eventId: 'evt_X' }), /pattern/],
    ['key different from resourceId', message(event, 'payin_2'), /key must equal resourceId/],
  ] as const) {
    test(`${label} goes to the DLQ with the reason, nothing recorded`, async () => {
      const { ledger, dlq, useCase } = setup();
      const outcome = await useCase.execute(msg);
      expect(outcome.action).toBe('dead-lettered');
      expect(dlq.sent).toHaveLength(1);
      expect(dlq.sent[0]?.reason).toMatch(reason);
      expect(ledger.list()).toHaveLength(0);
      expect(ledger.stats.deadLettered).toBe(1);
    });
  }

  test('a message without value (Kafka tombstone) goes to the DLQ as invalid JSON', async () => {
    const { ledger, dlq, useCase } = setup();
    const tombstone: IncomingMessage = { key: 'payin_1', value: undefined, partition: 0, offset: '0' };
    expect(await useCase.execute(tombstone)).toEqual({ action: 'dead-lettered', reason: 'invalid JSON' });
    expect(dlq.sent).toEqual([{ message: tombstone, reason: 'invalid JSON' }]);
    expect(ledger.list()).toHaveLength(0);
  });

  test('the ledger lists the entries of one resource, or all of them', async () => {
    const { ledger, useCase } = setup();
    const other = { ...event, eventId: 'evt_fedcba9876543210fedcba98', resourceId: 'payin_2' };
    await useCase.execute(message(event, 'payin_1', '0'));
    await useCase.execute(message(other, 'payin_2', '1'));
    expect(ledger.list('payin_2').map(e => e.eventId)).toEqual([other.eventId]);
    expect(ledger.list('payin_unknown')).toEqual([]);
    expect(ledger.list().map(e => e.resourceId)).toEqual(['payin_1', 'payin_2']);
  });
});
