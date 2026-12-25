import { ApplicationError } from '../../application/application-error.js';
import type { RequestContext } from '../../application/dto/request-context.js';
import type { PaymentEventPublisher } from '../../application/ports/event-publisher.js';
import type { Outbox } from '../../application/ports/outbox.js';
import type { PaymentEvent } from '../../domain/payment-event/payment-event.js';
import { failureReason } from './failure-reason.js';

/**
 * The outbox of PERSISTENCE=memory: publishes at once, or refuses. An event kept in memory would be lost at the next
 * stop, after Mangopay got its 200 (docs/adr/0008-webhook-outbox.md).
 */
export class DirectOutbox implements Outbox {
  constructor(private readonly publisher: PaymentEventPublisher) {}

  async add(event: PaymentEvent, ctx: RequestContext): Promise<void> {
    try {
      await this.publisher.publish(event, ctx);
    } catch (error) {
      throw new ApplicationError('EVENT_BUS_UNAVAILABLE', 'Event not stored, retry later', {
        reason: failureReason(error),
      });
    }
  }
}
