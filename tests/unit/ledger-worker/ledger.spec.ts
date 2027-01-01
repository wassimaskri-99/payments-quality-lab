import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DeadLetterPublisher, IncomingMessage } from '@ledger-worker/application/ports/ports';
import { ProcessPaymentEvent } from '@ledger-worker/application/use-cases/process-payment-event';
import { EventRefused } from '@ledger-worker/application/ports/ledger-repository';
import { balanceOf, entryFor, type LedgerEntry, type PaymentEventFact, postingsOf } from '@ledger-worker/domain/ledger';
import { AjvEventValidator } from '@ledger-worker/infrastructure/ajv-event-validator';
import { clock, RecordingMetrics } from './fakes';
import { listenForMetrics } from '@ledger-worker/interface/http/metrics-listener';
import { PrometheusMetrics } from '@ledger-worker/infrastructure/prometheus-metrics';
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
  const metrics = new RecordingMetrics();
  const validator = new AjvEventValidator(schema);
  const useCase = new ProcessPaymentEvent({ ledger, validator, deadLetters: dlq, metrics, clock });
  return { ledger, dlq, metrics, useCase };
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

  test('DLQ not reachable: the error goes up so that Kafka gives the message again, and it is not counted as put aside', async () => {
    const { ledger, dlq, useCase } = setup();
    const send = dlq.send.bind(dlq);
    dlq.send = () => Promise.reject(new Error('broker down'));
    const poison = message('{"not": "json"');
    await expect(useCase.execute(poison)).rejects.toThrow('broker down');
    expect(useCase.stats).toEqual({ processed: 0, duplicates: 0, deadLettered: 0 });
    dlq.send = send;
    expect(await useCase.execute(poison)).toEqual({ action: 'dead-lettered', reason: 'invalid JSON' });
    expect(dlq.sent).toEqual([{ message: poison, reason: 'invalid JSON' }]);
    expect(await ledger.list()).toEqual([]);
  });

  test('storage down: the error goes up so that Kafka gives the message again, nothing in the DLQ', async () => {
    const { ledger, dlq, useCase } = setup();
    ledger.record = () => Promise.reject(new Error('storage down'));
    await expect(useCase.execute(message(event))).rejects.toThrow('storage down');
    expect(dlq.sent).toEqual([]);
    expect(useCase.stats).toEqual({ processed: 0, duplicates: 0, deadLettered: 0 });
  });
});

test.describe('Refunds in the ledger (unit)', () => {
  const amount = (value: number) => ({ value, currency: 'EUR' });
  const payin = { payinId: 'pay_0123456789ab', status: 'SUCCEEDED', amount: amount(2500) };
  const refund = { refundId: 'ref_0123456789ab', status: 'SUCCEEDED', amount: amount(1000) };
  const refunded = (n: number, changes: object = {}) => {
    const eventId = `evt_${String(n).padStart(24, '0')}`;
    const value = { ...event, eventId, type: 'PAYIN_REFUND_SUCCEEDED', resourceId: 'refund_1', payin, refund };
    return message({ ...value, ...changes }, 'refund_1', String(n));
  };

  test('three events for one refund: one debit; it can come before the credit of its pay-in', async () => {
    const { ledger, useCase } = setup();
    expect(await useCase.execute(refunded(1))).toEqual({ action: 'recorded' });
    expect(await useCase.execute(refunded(2))).toEqual({ action: 'already-debited' });
    expect(await useCase.execute(refunded(3))).toEqual({ action: 'already-debited' });
    expect(await useCase.execute(message({ ...event, payin }))).toEqual({ action: 'recorded' });
    const { payinId } = payin;
    expect(ledger.entries).toEqual([
      {
        eventId: 'evt_000000000000000000000001',
        payinId,
        refundId: refund.refundId,
        amountCents: 1000,
        currency: 'EUR',
        direction: 'debit',
      },
      { eventId: event.eventId, payinId, amountCents: 2500, currency: 'EUR', direction: 'credit' },
    ]);
    expect(await ledger.totals()).toEqual([{ currency: 'EUR', credits: 2500, debits: 1000 }]);
  });

  test('two refunds of one pay-in: two debits', async () => {
    const { ledger, useCase } = setup();
    await useCase.execute(refunded(1));
    await useCase.execute(refunded(2, { refund: { ...refund, refundId: 'ref_00000000000b' } }));
    expect(await ledger.totals()).toEqual([{ currency: 'EUR', credits: 0, debits: 2000 }]);
  });

  for (const [what, changes] of [
    ['that failed', { type: 'PAYIN_REFUND_FAILED', refund: { ...refund, status: 'FAILED' } }],
    ['announced as done, but not confirmed', { refund: { ...refund, status: 'CREATED' } }],
    ['that is not ours', { refund: undefined, payin: undefined }],
    ['of a pay-in event', { type: 'PAYIN_NORMAL_FAILED' }],
  ] as const) {
    test(`a refund ${what}: recorded, no money moves`, async () => {
      const { ledger, useCase } = setup();
      expect(await useCase.execute(refunded(1, changes))).toEqual({ action: 'recorded' });
      expect(ledger.entries).toEqual([]);
    });
  }

  test('a refund without its pay-in: DLQ, nothing recorded', async () => {
    const { ledger, dlq, useCase } = setup();
    const outcome = await useCase.execute(refunded(1, { payin: undefined }));
    expect(outcome).toEqual({ action: 'dead-lettered', reason: 'refund without its payin' });
    expect(dlq.sent).toHaveLength(1);
    expect(await ledger.list()).toEqual([]);
  });
});

test.describe('entryFor (unit): which events move money', () => {
  const fact = (type: string, status?: 'CREATED' | 'SUCCEEDED' | 'FAILED'): PaymentEventFact => ({
    eventId: event.eventId,
    type,
    resourceId: 'payin_1',
    occurredAt: new Date(event.occurredAt),
    receivedAt: new Date(event.receivedAt),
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

test.describe('Double entry (unit)', () => {
  const base = { eventId: event.eventId, payinId: 'pay_0123456789ab', amountCents: 2500, currency: 'EUR' };
  const credit: LedgerEntry = { ...base, direction: 'credit' };
  const debit: LedgerEntry = { ...base, refundId: 'ref_0123456789ab', direction: 'debit' };
  const money = { amountCents: 2500, currency: 'EUR' };

  test('a pay-in: Mangopay holds the money (debit), and it is owed to the beneficiary (credit)', () => {
    expect(postingsOf(credit)).toEqual([
      { account: 'mangopay_clearing', direction: 'debit', ...money },
      { account: 'beneficiary_payable', direction: 'credit', ...money },
    ]);
  });

  test('a refund: the exact opposite', () => {
    expect(postingsOf(debit)).toEqual([
      { account: 'mangopay_clearing', direction: 'credit', ...money },
      { account: 'beneficiary_payable', direction: 'debit', ...money },
    ]);
  });

  for (const [account, debits, credits, type, balance] of [
    ['mangopay_clearing', 2500, 1000, 'asset', 1500],
    ['beneficiary_payable', 1000, 2500, 'liability', 1500],
    ['mangopay_clearing', 0, 1000, 'asset', -1000], // the refund came before its pay-in
    ['beneficiary_payable', 1000, 0, 'liability', -1000],
  ] as const) {
    test(`balance of ${account}, ${debits} debited and ${credits} credited: ${balance}`, () => {
      const sums = { account, currency: 'EUR', debits, credits };
      expect(balanceOf(sums)).toEqual({ ...sums, type, balance });
    });
  }
});

test.describe('Metrics of the worker (unit)', () => {
  const payin = { payinId: 'pay_0123456789ab', status: 'SUCCEEDED', amount: { value: 2500, currency: 'EUR' } };
  const paid = { ...event, payin };
  const other = (n: number) => ({ ...paid, eventId: `evt_${String(n).padStart(24, '0')}` });
  const refund = { refundId: 'ref_0123456789ab', status: 'SUCCEEDED', amount: payin.amount };
  const refunded = (n: number) => ({ ...other(n), type: 'PAYIN_REFUND_SUCCEEDED', refund });

  test('each event once, by its outcome; the delay only for what is really recorded', async () => {
    const { metrics, useCase } = setup();
    const moneyless = { ...other(4), payin: undefined };
    for (const value of [paid, paid, other(1), refunded(2), refunded(3), moneyless, moneyless]) {
      await useCase.execute(message(value));
    }
    const outcome = (name: string) => ['ledger_entries_total', { outcome: name }];
    const delay = ['ledger_delay_seconds', {}, 2.5];
    expect(metrics.recorded).toEqual([
      outcome('recorded'),
      delay,
      outcome('duplicate'),
      outcome('already_credited'),
      outcome('recorded'),
      delay,
      outcome('already_debited'),
      outcome('no_entry'),
      outcome('duplicate'),
    ]);
  });

  test('received "later" than now, by another clock: 0, never negative', async () => {
    const { metrics, useCase } = setup();
    await useCase.execute(message({ ...paid, receivedAt: '2025-12-17T14:00:04.000Z' }));
    expect(metrics.recorded.at(-1)).toEqual(['ledger_delay_seconds', {}, 0]);
  });

  test('a date of reception that cannot be read: no delay, and the money is recorded', async () => {
    const { ledger, metrics, useCase } = setup();
    expect(await useCase.execute(message({ ...paid, receivedAt: '2016-12-31T23:59:60Z' }))).toEqual({
      action: 'recorded',
    });
    expect(ledger.entries).toHaveLength(1);
    expect(metrics.recorded).toEqual([['ledger_entries_total', { outcome: 'recorded' }]]);
  });

  test('a rejected message, by its reason', async () => {
    const { ledger, metrics, useCase } = setup();
    await useCase.execute(message('{'));
    await useCase.execute(message({ ...paid, amount: 1 }));
    await useCase.execute(message(paid, 'payin_2'));
    ledger.record = () => Promise.reject(new EventRefused('SQLSTATE 23514'));
    await useCase.execute(message(paid));
    expect(metrics.recorded).toEqual(
      ['invalid_json', 'schema_violation', 'key_mismatch', 'storage_refused'].map(reason => [
        'dlq_messages_total',
        { reason },
      ]),
    );
  });

  test('exposed from the start, at 0', async () => {
    const text = await new PrometheusMetrics().render();
    expect(text).toContain('dlq_messages_total{reason="storage_refused"} 0');
    expect(text).toContain('ledger_entries_total{outcome="recorded"} 0');
    expect(text).toContain('ledger_delay_seconds_bucket{le="60"} 0');
  });
  test('GET /metrics on a port of its own, nothing else there; a port already taken is an error', async () => {
    const metrics = new PrometheusMetrics();
    const taken = createServer().listen(0, '127.0.0.1');
    await new Promise(resolve => taken.once('listening', resolve));
    const { port } = taken.address() as AddressInfo;
    await expect(listenForMetrics(metrics, { port, host: '127.0.0.1' })).rejects.toThrow('EADDRINUSE');
    await new Promise(resolve => taken.close(resolve));
    const stop = await listenForMetrics(metrics, { port, host: '127.0.0.1' });
    const res = await fetch(`http://127.0.0.1:${port}/metrics`);
    expect([res.status, res.headers.get('content-type')]).toEqual([200, metrics.contentType]);
    expect(await res.text()).toBe(await metrics.render());
    expect((await fetch(`http://127.0.0.1:${port}/totals`)).status).toBe(404);
    stop();
  });
});
