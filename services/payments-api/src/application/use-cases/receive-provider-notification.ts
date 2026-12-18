import { eventIdOf, paymentEventFrom } from '../../domain/payment-event/payment-event.js';
import { ApplicationError } from '../application-error.js';
import type { NotificationOutcome, ProviderNotificationCommand } from '../dto/notification.dto.js';
import type { RequestContext } from '../dto/request-context.js';
import type { PaymentEventPublisher } from '../ports/event-publisher.js';
import type { Clock } from '../ports/system.js';

/**
 * Use case: turn a Mangopay notification into a PaymentEvent, published once.
 * Mangopay retries until it gets a 200 within 2 s, so duplicates (also concurrent ones) are expected.
 */
export class ReceiveProviderNotification {
  // eventIds already published (production: Redis / DB with a TTL)
  private readonly published = new Set<string>();
  private readonly inFlight = new Map<string, Promise<NotificationOutcome>>();

  constructor(
    private readonly publisher: PaymentEventPublisher,
    private readonly clock: Clock,
  ) {}

  execute(cmd: ProviderNotificationCommand, ctx: RequestContext): Promise<NotificationOutcome> {
    const eventId = eventIdOf(cmd);
    if (this.published.has(eventId)) return Promise.resolve('duplicate');
    const running = this.inFlight.get(eventId);
    if (running) return running.then(() => 'duplicate');

    const work = this.publish(cmd, ctx).finally(() => this.inFlight.delete(eventId));
    this.inFlight.set(eventId, work);
    return work;
  }

  private async publish(cmd: ProviderNotificationCommand, ctx: RequestContext): Promise<NotificationOutcome> {
    const event = paymentEventFrom(cmd, this.clock.now());
    try {
      await this.publisher.publish(event, ctx);
    } catch {
      throw new ApplicationError('EVENT_BUS_UNAVAILABLE', 'Event not stored, retry later');
    }
    this.published.add(event.eventId); // only after success: a failed publish must be retried
    return 'published';
  }
}
