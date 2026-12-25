import { test, expect } from '@playwright/test';
import { Email, PayerId, PersonName } from '@payments-api/domain/payer/value-objects';
import { eventIdOf, paymentEventFrom } from '@payments-api/domain/payment-event/payment-event';
import { DomainError } from '@payments-api/domain/shared/domain-error';

const notification = { eventType: 'PAYIN_NORMAL_SUCCEEDED', resourceId: 'payin_1', unixDate: 1765980000 };

/** The rule of the DomainError thrown by `build` (undefined if nothing is thrown). */
const ruleOf = (build: () => unknown): string | undefined => {
  try {
    build();
    return undefined;
  } catch (e) {
    return e instanceof DomainError ? e.rule : undefined;
  }
};

test.describe('domain (unit)', () => {
  test('value objects accept valid values', () => {
    expect(PayerId.parse('usr_0123456789ab')).toBe('usr_0123456789ab');
    expect(Email.parse('wassim+test@example.com')).toBe('wassim+test@example.com');
    expect(PersonName.parse('Wassim', 'firstName')).toBe('Wassim');
  });

  test('value objects accept values at their maximum length', () => {
    const name = 'x'.repeat(100);
    const email = `${'a'.repeat(249)}@b.co`; // 254 chars
    expect(PersonName.parse(name, 'firstName')).toBe(name);
    const outsideTheBasicPlane = '\u{20BB7}'.repeat(100); // 200 UTF-16 units, 100 characters
    expect(PersonName.parse(outsideTheBasicPlane, 'firstName')).toBe(outsideTheBasicPlane);
    expect(() => PersonName.parse(`${outsideTheBasicPlane}x`, 'firstName')).toThrow('1 to 100');
    expect(Email.parse(email)).toBe(email);
  });

  // rule + message: the message is what the client reads in the 400 body
  for (const [label, build, rule, message] of [
    ['payer id with wrong prefix', () => PayerId.parse('usr_XYZ'), 'payer-id-format', 'Invalid payer id: usr_XYZ'],
    ['payer id with text before', () => PayerId.parse('xusr_0123456789ab'), 'payer-id-format', /Invalid payer id/],
    ['payer id with text after', () => PayerId.parse('usr_0123456789abX'), 'payer-id-format', /Invalid payer id/],
    ['email without domain dot', () => Email.parse('a@b'), 'email-format', 'Invalid email format'],
    ['email with two @', () => Email.parse('a@b@c.co'), 'email-format', /Invalid email/],
    ['email with text after the tld', () => Email.parse('a@b.co@'), 'email-format', /Invalid email/],
    ['email over 254 chars', () => Email.parse(`${'a'.repeat(250)}@b.co`), 'email-format', /Invalid email/],
    ['email with U+0000', () => Email.parse('a\0@b.co'), 'email-format', /Invalid email/],
    [
      'name with U+0000',
      () => PersonName.parse('A\0', 'firstName'),
      'person-name',
      'firstName contains a character that is not allowed',
    ],
    ['name with a lone surrogate', () => PersonName.parse('A\ud83d', 'firstName'), 'person-name', /not allowed/],
    ['blank name', () => PersonName.parse('   ', 'firstName'), 'person-name', 'firstName must be 1 to 100 characters'],
    ['name over 100 chars', () => PersonName.parse('x'.repeat(101), 'lastName'), 'person-name', /^lastName must/],
  ] as const) {
    test(`value objects refuse ${label}`, () => {
      expect(build).toThrow(DomainError);
      expect(build).toThrow(message);
      expect(ruleOf(build)).toBe(rule);
    });
  }

  test('a notification whose resource id cannot be stored is refused', () => {
    const build = () => paymentEventFrom({ ...notification, resourceId: 'payin\0' }, new Date());
    expect(ruleOf(build)).toBe('resource-id');
    expect(build).toThrow('Resource id has a character that is not allowed');
  });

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

  for (const [label, eventType] of [
    ['text before', 'xPAYIN_NORMAL_SUCCEEDED'],
    ['text after', 'PAYIN_NORMAL_SUCCEEDEDx'],
    ['over 64 chars', 'A'.repeat(65)],
  ] as const) {
    test(`a payment event refuses an event type with ${label}`, () => {
      const build = () => paymentEventFrom({ ...notification, eventType }, new Date());
      expect(build).toThrow(`Invalid event type: ${eventType}`);
      expect(ruleOf(build)).toBe('event-type');
    });
  }

  test('a payment event refuses an empty resource id', () => {
    const build = () => paymentEventFrom({ ...notification, resourceId: '' }, new Date());
    expect(build).toThrow('Resource id is empty');
    expect(ruleOf(build)).toBe('resource-id');
  });

  test('an invalid email error never repeats the email (personal data)', () => {
    expect(() => Email.parse('ada.lovelace@nowhere')).toThrow(/^Invalid email format$/);
  });

  test('a domain error is named DomainError (that is the label in logs and stack traces)', () => {
    expect(new DomainError('any-rule', 'any message').name).toBe('DomainError');
  });
});
