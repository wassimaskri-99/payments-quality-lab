import { test, expect } from '@playwright/test';
import { ApiError } from '../../services/payments-api/src/errors';
import { WebhookHandler } from '../../services/payments-api/src/events/webhook-handler';
import type { EventPublisher, OutgoingEvent } from '../../services/payments-api/src/events/event-publisher';
import { eventIdOf, toPaymentEvent } from '../../services/payments-api/src/domain/payment-event';

class FakePublisher implements EventPublisher {
  readonly kind = 'memory' as const;
  readonly sent: OutgoingEvent[] = [];
  failures = 0;
  async publish(event: OutgoingEvent) {
    if (this.failures > 0) {
      this.failures--;
      throw new Error('broker down');
    }
    this.sent.push(event);
  }
  close() {
    return Promise.resolve();
  }
}

const notification = { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: 'payin_1', Date: '1765980000' };

test.describe('WebhookHandler + payment event (unit)', () => {
  test('eventId is stable for the same notification and differs when the date changes', () => {
    expect(eventIdOf(notification)).toBe(eventIdOf({ ...notification }));
    expect(eventIdOf(notification)).not.toBe(eventIdOf({ ...notification, Date: '1765980001' }));
    expect(eventIdOf(notification)).toMatch(/^evt_[a-f0-9]{24}$/);
  });

  test('the event converts the unix Date to ISO and keeps the resource id', () => {
    const event = toPaymentEvent(notification, new Date('2026-01-01T00:00:00Z'));
    expect(event).toMatchObject({
      resourceId: 'payin_1',
      occurredAt: '2025-12-17T14:00:00.000Z',
      source: 'mangopay-webhook',
    });
    expect(event.receivedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  test('publishes once with key = resource id, then answers duplicate', async () => {
    const publisher = new FakePublisher();
    const handler = new WebhookHandler(publisher, 'payments.events');
    expect(await handler.handle(notification)).toBe('published');
    expect(await handler.handle(notification)).toBe('duplicate');
    expect(publisher.sent).toHaveLength(1);
    expect(publisher.sent[0]).toMatchObject({ topic: 'payments.events', key: 'payin_1' });
  });

  test('concurrent identical notifications publish once', async () => {
    const publisher = new FakePublisher();
    const handler = new WebhookHandler(publisher, 'payments.events');
    const outcomes = await Promise.all([1, 2, 3, 4].map(() => handler.handle(notification)));
    expect(outcomes.filter(o => o === 'published')).toHaveLength(1);
    expect(publisher.sent).toHaveLength(1);
  });

  test('broker down -> ApiError 503, and the next try publishes (nothing is lost as duplicate)', async () => {
    const publisher = new FakePublisher();
    publisher.failures = 1;
    const handler = new WebhookHandler(publisher, 'payments.events');
    const error = await handler.handle(notification).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(503);
    expect(await handler.handle(notification)).toBe('published');
  });
});
