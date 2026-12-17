import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { Ledger } from '../../services/ledger-worker/src/ledger';

const schema = JSON.parse(readFileSync('contracts/events/payment-event.schema.json', 'utf8')) as object;
const event = {
  eventId: 'evt_0123456789abcdef01234567',
  type: 'PAYIN_NORMAL_SUCCEEDED',
  resourceId: 'payin_1',
  occurredAt: '2025-12-17T14:00:00.000Z',
  receivedAt: '2025-12-17T14:00:01.000Z',
  source: 'mangopay-webhook',
};
const message = (value: unknown, key = 'payin_1', offset = '0') => ({
  key,
  value: typeof value === 'string' ? value : JSON.stringify(value),
  partition: 0,
  offset,
});

test.describe('Ledger (unit)', () => {
  test('records a valid event', () => {
    const ledger = new Ledger(schema);
    expect(ledger.accept(message(event)).action).toBe('record');
    expect(ledger.list('payin_1')).toHaveLength(1);
    expect(ledger.stats).toEqual({ processed: 1, duplicates: 0, deadLettered: 0 });
  });

  test('the same eventId twice is recorded once', () => {
    const ledger = new Ledger(schema);
    ledger.accept(message(event, 'payin_1', '0'));
    expect(ledger.accept(message(event, 'payin_1', '1')).action).toBe('skip-duplicate');
    expect(ledger.list()).toHaveLength(1);
    expect(ledger.stats.duplicates).toBe(1);
  });

  for (const [label, msg, reason] of [
    ['invalid JSON', message('{"not": "json"'), /invalid JSON/],
    ['missing field', message({ ...event, eventId: undefined }), /eventId/],
    ['unknown field', message({ ...event, amount: 10 }), /additional properties/],
    ['bad eventId format', message({ ...event, eventId: 'evt_X' }), /pattern/],
    ['key different from resourceId', message(event, 'payin_2'), /key must equal resourceId/],
  ] as const) {
    test(`${label} goes to the dead-letter queue with the reason`, () => {
      const ledger = new Ledger(schema);
      const decision = ledger.accept(msg);
      expect(decision.action).toBe('dead-letter');
      expect(decision.action === 'dead-letter' && decision.reason).toMatch(reason);
      expect(ledger.list()).toHaveLength(0);
      expect(ledger.stats.deadLettered).toBe(1);
    });
  }
});
