import { test, expect } from '@playwright/test';
import { ProviderFailure } from '../../../services/payments-api/src/application/ports/payment-provider';
import { InMemoryIdempotencyStore } from '../../../services/payments-api/src/infrastructure/idempotency/in-memory-idempotency-store';
import {
  fromNaturalUserDto,
  toCreateNaturalUserDto,
} from '../../../services/payments-api/src/infrastructure/mangopay/mangopay.mapper';
import { toMessage } from '../../../services/payments-api/src/infrastructure/messaging/payment-event.message';
import { Email, PersonName } from '../../../services/payments-api/src/domain/payer/value-objects';
import { paymentEventFrom } from '../../../services/payments-api/src/domain/payment-event/payment-event';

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
    expect(fromNaturalUserDto({ Id: 'user_m_1' })).toEqual({ providerUserId: 'user_m_1' });
    for (const body of [null, {}, { Id: '' }, { Id: 42 }]) {
      expect(() => fromNaturalUserDto(body)).toThrow(ProviderFailure);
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
  });

  test('idempotency store: replay, conflict, concurrency, failure forgotten', async () => {
    const store = new InMemoryIdempotencyStore<number>();
    let runs = 0;
    const work = () => new Promise<number>(r => setTimeout(() => r(++runs), 10));
    const kinds = (await Promise.all([1, 2].map(() => store.run('k', 'f', work)))).map(o => o.kind).sort();
    expect(kinds).toEqual(['first', 'replay']);
    expect(await store.run('k', 'other', work)).toEqual({ kind: 'conflict' });
    await expect(store.run('k2', 'f', () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect((await store.run('k2', 'f', work)).kind).toBe('first');
    expect(runs).toBe(2);
  });
});
