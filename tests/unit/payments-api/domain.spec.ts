import { test, expect } from '@playwright/test';
import { Email, PayerId, PersonName } from '../../../services/payments-api/src/domain/payer/value-objects';
import { eventIdOf, paymentEventFrom } from '../../../services/payments-api/src/domain/payment-event/payment-event';
import { DomainError } from '../../../services/payments-api/src/domain/shared/domain-error';

const notification = { eventType: 'PAYIN_NORMAL_SUCCEEDED', resourceId: 'payin_1', unixDate: 1765980000 };

test.describe('domain (unit)', () => {
  test('value objects accept valid values', () => {
    expect(PayerId.parse('usr_0123456789ab')).toBe('usr_0123456789ab');
    expect(Email.parse('wassim+test@example.com')).toBe('wassim+test@example.com');
    expect(PersonName.parse('Wassim', 'firstName')).toBe('Wassim');
  });

  for (const [label, build] of [
    ['payer id with wrong prefix', () => PayerId.parse('usr_XYZ')],
    ['email without domain dot', () => Email.parse('a@b')],
    ['email over 254 chars', () => Email.parse(`${'a'.repeat(250)}@b.co`)],
    ['blank name', () => PersonName.parse('   ', 'firstName')],
    ['name over 100 chars', () => PersonName.parse('x'.repeat(101), 'lastName')],
  ] as const) {
    test(`value objects refuse ${label}`, () => {
      expect(build).toThrow(DomainError);
    });
  }

  test('eventId is stable for the same notification and changes with the date', () => {
    expect(eventIdOf(notification)).toBe(eventIdOf({ ...notification }));
    expect(eventIdOf(notification)).not.toBe(eventIdOf({ ...notification, unixDate: 1765980001 }));
    expect(eventIdOf(notification)).toMatch(/^evt_[a-f0-9]{24}$/);
  });

  test('a payment event converts the unix date and refuses a bad event type', () => {
    const event = paymentEventFrom(notification, new Date('2026-01-01T00:00:00Z'));
    expect(event.occurredAt.toISOString()).toBe('2025-12-17T14:00:00.000Z');
    expect(event.source).toBe('mangopay-webhook');
    expect(() => paymentEventFrom({ ...notification, eventType: 'lower' }, new Date())).toThrow(DomainError);
  });
});
