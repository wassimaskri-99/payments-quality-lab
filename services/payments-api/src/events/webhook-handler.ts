import { ApiError } from '../errors.js';
import { type MangopayNotification, eventIdOf, toPaymentEvent } from '../domain/payment-event.js';
import type { EventPublisher } from './event-publisher.js';

// Mangopay must get a 200 within 2 s, otherwise it retries later: the same notification can
// arrive several times (or at the same moment). It is published once; the rest are "duplicate".
export type WebhookOutcome = 'published' | 'duplicate';

export class WebhookHandler {
  // eventIds already published (a real service would keep this in Redis / a DB table with a TTL)
  private readonly published = new Set<string>();
  private readonly inFlight = new Map<string, Promise<WebhookOutcome>>();

  constructor(
    private readonly publisher: EventPublisher,
    private readonly topic: string,
  ) {}

  handle(notification: MangopayNotification): Promise<WebhookOutcome> {
    const eventId = eventIdOf(notification);
    if (this.published.has(eventId)) return Promise.resolve('duplicate');
    const running = this.inFlight.get(eventId);
    if (running) return running.then(() => 'duplicate');

    const work = this.publish(notification).finally(() => this.inFlight.delete(eventId));
    this.inFlight.set(eventId, work);
    return work;
  }

  private async publish(notification: MangopayNotification): Promise<WebhookOutcome> {
    const event = toPaymentEvent(notification);
    try {
      // key = resource id: same payment -> same partition -> events stay in order
      await this.publisher.publish({ topic: this.topic, key: event.resourceId, value: event });
    } catch {
      throw new ApiError(503, 'EVENT_BUS_UNAVAILABLE', 'Event not stored, retry later');
    }
    this.published.add(event.eventId); // only after success: a failed publish must be retried
    return 'published';
  }
}
