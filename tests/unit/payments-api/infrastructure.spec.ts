import { test, expect } from '@playwright/test';
import { ProviderFailure } from '@payments-api/application/ports/payment-provider';
import { InMemoryIdempotencyRecords } from '@payments-api/infrastructure/idempotency/in-memory-idempotency-records';
import { LeasedIdempotencyStore } from '@payments-api/infrastructure/idempotency/leased-idempotency-store';
import { sleep, systemClock } from '@payments-api/infrastructure/system/system';
import { providerIdempotencyKey } from '@payments-api/infrastructure/mangopay/idempotency-key';
import {
  fromApiResponseDto,
  fromNaturalUserDto,
  toCreateNaturalUserDto,
} from '@payments-api/infrastructure/mangopay/mangopay.mapper';
import {
  fromCreatedPayInDto,
  toCreateCardWebPayInDto,
  toPayinOutcome,
} from '@payments-api/infrastructure/mangopay/mangopay-payin.mapper';
import { Money, ReturnUrl } from '@payments-api/domain/payin/value-objects';
import { fromMessage, headersOf, toMessage } from '@payments-api/infrastructure/messaging/payment-event.message';
import {
  KafkaTransport,
  NoopTransport,
  RecordingEventPublisher,
} from '@payments-api/infrastructure/messaging/publishers';
import { Email, PersonName } from '@payments-api/domain/payer/value-objects';
import { paymentEventFrom } from '@payments-api/domain/payment-event/payment-event';
import { anEvent } from '@support/payment-events';
import { context } from './fakes';

const answered = (body: unknown) => ({ body, attempts: 2 });

/** [kind, attempts, status] of the ProviderFailure thrown; anything else fails the test. */
const failureOf = (map: () => unknown) => {
  try {
    return map();
  } catch (e) {
    return e instanceof ProviderFailure && [e.kind, e.attempts, e.status];
  }
};

test.describe('infrastructure mappers and stores (unit)', () => {
  test('payer identity maps to the Mangopay PascalCase DTO (PAYER, T&C accepted)', () => {
    const dto = toCreateNaturalUserDto({
      firstName: PersonName.parse('Wassim', 'firstName'),
      lastName: PersonName.parse('Askri', 'lastName'),
      email: Email.parse('wassim@example.com'),
    });
    expect(dto).toEqual({
      FirstName: 'Wassim',
      LastName: 'Askri',
      Email: 'wassim@example.com',
      UserCategory: 'PAYER',
      TermsAndConditionsAccepted: true,
      Tag: 'payments-quality-lab',
    });
  });

  test('a Mangopay 200 without Id is a provider failure, never a payer', () => {
    expect(fromNaturalUserDto(answered({ Id: 'user_m_1' }))).toEqual({ providerUserId: 'user_m_1' });
    for (const body of [null, {}, { Id: '' }, { Id: 42 }]) {
      expect(failureOf(() => fromNaturalUserDto(answered(body)))).toEqual(['UNAVAILABLE', 2, undefined]);
    }
  });

  test('the key sent to Mangopay is a UUID: same request, same key; other body, operation or client key, another one', () => {
    const key = (operation = '/users', clientKey = 'client_key'.padEnd(64, '_'), body: object = { a: 1 }) =>
      providerIdempotencyKey(operation, clientKey, body);
    expect(key()).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(key()).toBe(key());
    const others = [key('/payins'), key('/users', 'another_client_key'), key('/users', undefined, { a: 2 })];
    expect(new Set([key(), ...others]).size).toBe(4);
  });

  test('the original answer of a request: its body after a success, otherwise the failure it stood for', () => {
    expect(fromApiResponseDto({ StatusCode: '200', Resource: { Id: 'user_m_1' } }, 2)).toEqual({ Id: 'user_m_1' });
    const originalFailure = (body: unknown) => failureOf(() => fromApiResponseDto(body, 2));
    expect(originalFailure({ StatusCode: '400' })).toEqual(['REJECTED', 2, 400]);
    expect(originalFailure({ StatusCode: '429' })).toEqual(['UNAVAILABLE', 2, 429]);
    expect(originalFailure({ StatusCode: '500' })).toEqual(['UNAVAILABLE', 2, 500]);
    expect(originalFailure({ StatusCode: '300' })).toEqual(['UNAVAILABLE', 2, 300]);
    for (const unreadable of [null, {}, { StatusCode: 'x' }]) {
      expect(originalFailure(unreadable)).toEqual(['UNAVAILABLE', 2, undefined]);
    }
  });

  test('a pay-in maps to the Card Web PayIn of Mangopay: our wallet, no fee, no card data', () => {
    const request = {
      providerUserId: 'user_m_1',
      amount: Money.create(2500, 'EUR'),
      returnUrl: ReturnUrl.parse('https://shop.example.com/return'),
    };
    expect(toCreateCardWebPayInDto(request, 'wlt_m_1')).toEqual({
      AuthorId: 'user_m_1',
      CreditedWalletId: 'wlt_m_1',
      DebitedFunds: { Currency: 'EUR', Amount: 2500 },
      Fees: { Currency: 'EUR', Amount: 0 },
      ReturnURL: 'https://shop.example.com/return',
      CardType: 'CB_VISA_MASTERCARD',
      Culture: 'FR',
      SecureMode: 'DEFAULT',
      Tag: 'payments-quality-lab',
    });
  });

  test('a new pay-in without an Id or a web page to go to is a provider failure', () => {
    const page = 'https://pay.example.com/1';
    expect(fromCreatedPayInDto(answered({ Id: 'p', RedirectURL: page }))).toEqual({
      providerPayinId: 'p',
      redirectUrl: page,
    });
    for (const body of [
      null,
      {},
      { Id: 'p' },
      { Id: '', RedirectURL: page },
      { Id: 'p', RedirectURL: 'javascript:1' },
    ]) {
      expect(failureOf(() => fromCreatedPayInDto(answered(body)))).toEqual(['UNAVAILABLE', 2, undefined]);
    }
  });

  test('the outcome of a pay-in is only read from an answer about this pay-in and this amount', () => {
    const answer = { Id: 'p', Status: 'SUCCEEDED', DebitedFunds: { Currency: 'EUR', Amount: 2500 } };
    const outcome = (changes: object) =>
      toPayinOutcome(answered({ ...answer, ...changes }), 'p', Money.create(2500, 'EUR'));
    expect(outcome({})).toEqual({ status: 'SUCCEEDED' });
    expect(outcome({ Status: 'CREATED' })).toBeUndefined();
    expect(outcome({ Status: 'FAILED', ResultCode: '101101' })).toEqual({ status: 'FAILED', failureCode: '101101' });
    expect(outcome({ Status: 'FAILED', ResultCode: 'odd' })).toEqual({ status: 'FAILED' });
    for (const other of [
      { Id: 'q' },
      { DebitedFunds: { Currency: 'EUR', Amount: 1 } },
      { DebitedFunds: { Currency: 'USD', Amount: 2500 } },
      { DebitedFunds: undefined },
    ]) {
      expect(failureOf(() => outcome(other))).toEqual(['UNAVAILABLE', 2, undefined]);
    }
  });

  test('a payment event maps to the Kafka message with ISO dates', () => {
    const event = paymentEventFrom(
      { eventType: 'PAYIN_NORMAL_SUCCEEDED', resourceId: 'payin_1', unixDate: 1765980000 },
      new Date('2026-01-01T00:00:00Z'),
    );
    expect(toMessage(event)).toEqual({
      eventId: event.eventId,
      type: 'PAYIN_NORMAL_SUCCEEDED',
      resourceId: 'payin_1',
      occurredAt: '2025-12-17T14:00:00.000Z',
      receivedAt: '2026-01-01T00:00:00.000Z',
      source: 'mangopay-webhook',
    });
    expect(fromMessage(toMessage(event))).toEqual(event);
  });

  test('idempotency store: replay, conflict, concurrency, failure forgotten', async () => {
    const store = new LeasedIdempotencyStore<number>({
      records: new InMemoryIdempotencyRecords(),
      codec: { encode: n => n, decode: Number },
      clock: systemClock,
      sleep,
      policy: { leaseMs: 30_000, ttlMs: 60_000, waitMs: 5_000 },
    });
    let runs = 0;
    const work = () => new Promise<number>(r => setTimeout(() => r(++runs), 10));
    const kinds = (await Promise.all([1, 2].map(() => store.run('k', 'f', work)))).map(o => o.kind).sort();
    expect(kinds).toEqual(['first', 'replay']);
    expect(await store.run('k', 'other', work)).toEqual({ kind: 'conflict' });
    await expect(store.run('k2', 'f', () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect((await store.run('k2', 'f', work)).kind).toBe('first');
    expect(runs).toBe(2);
  });

  test('a published record carries the content type and the request id as headers', async () => {
    const publisher = new RecordingEventPublisher(new NoopTransport(), 'payments.events');
    const event = paymentEventFrom(
      { eventType: 'PAYIN_NORMAL_SUCCEEDED', resourceId: 'payin_1', unixDate: 1765980000 },
      new Date('2026-01-01T00:00:00Z'),
    );
    await publisher.publish(event, context('5e8a1c2d-3b4f-4a6e-9d7c-0f1e2d3c4b5a'));
    expect(publisher.published[0]?.headers).toEqual({
      'content-type': 'application/json',
      'x-request-id': '5e8a1c2d-3b4f-4a6e-9d7c-0f1e2d3c4b5a',
    });
  });

  test('only the last 1000 published records are kept in memory', async () => {
    const publisher = new RecordingEventPublisher(new NoopTransport(), 'payments.events');
    const events = Array.from({ length: 1001 }, () => anEvent());
    for (const event of events) await publisher.publish(event, context());
    expect(publisher.published.map(r => r.key)).toEqual(events.slice(1).map(e => e.resourceId));
  });

  test('without a broker the event bus is always ready', async () => {
    expect(await new RecordingEventPublisher(new NoopTransport(), 'payments.events').isReady()).toBe(true);
  });

  test('a publisher switched down by the test hook is not ready', async () => {
    const publisher = new RecordingEventPublisher(new NoopTransport(), 'payments.events');
    publisher.down = true;
    expect(await publisher.isReady()).toBe(false);
  });

  test('a Kafka transport whose broker does not answer is not ready', async () => {
    // port 1 on localhost: nothing listens, the connection is refused at once (no wait)
    const transport = new KafkaTransport({ brokers: ['127.0.0.1:1'], topic: 'payments.events', publishTimeoutMs: 500 });
    expect(await transport.isReady()).toBe(false);
    const record = { topic: 't', key: 'k', value: toMessage(anEvent()), headers: headersOf(context()) };
    await expect(transport.send(record)).rejects.toThrow();
    await expect(transport.send(record)).rejects.toThrow(); // with a new producer
    await transport.close();
  });
});
