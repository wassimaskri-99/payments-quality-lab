import { paymentEventFrom } from '../../domain/payment-event/payment-event.js';
import type { NotificationOutcome, ProviderNotificationCommand } from '../dto/notification.dto.js';
import type { RequestContext } from '../dto/request-context.js';
import type { Clock } from '../ports/system.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';

/**
 * Use case: accept a Mangopay notification once, and leave the event to publish in the outbox.
 * Mangopay retries until it gets a 200 within 2 s, so duplicates (also concurrent ones) are expected.
 * Receipt and event are stored together or not at all: a retry after a failure is never lost as a duplicate.
 */
export class ReceiveProviderNotification {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
  ) {}

  async execute(cmd: ProviderNotificationCommand, ctx: RequestContext): Promise<NotificationOutcome> {
    const event = paymentEventFrom(cmd, this.clock.now());
    return this.unitOfWork.run(async ({ receipts, outbox }) => {
      if (!(await receipts.firstReceipt(event))) return 'duplicate';
      await outbox.add(event, ctx);
      return 'published';
    });
  }
}
