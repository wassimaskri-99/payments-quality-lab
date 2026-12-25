import type { FastifyBaseLogger } from 'fastify';
import type { CatchUpPayinDeps } from '../application/use-cases/catch-up-payin.js';
import type { ReceiveProviderNotificationDeps } from '../application/use-cases/receive-provider-notification.js';
import { loggableId } from '../infrastructure/logging/request-line.js';
import { failureReason } from '../infrastructure/messaging/failure-reason.js';
import type { OnStorageProblem } from '../infrastructure/persistence/postgres/postgres-database.js';

/** What the use cases and the storage tell the operator, without a request that fails. */
export interface Alerts {
  readonly onStorageProblem: OnStorageProblem;
  readonly onUnknownSuccess: ReceiveProviderNotificationDeps['onUnknownSuccess'];
  readonly onCatchUpFailure: CatchUpPayinDeps['onFailure'];
}

export const alertsIn = (log: FastifyBaseLogger): Alerts => ({
  onStorageProblem: (problem, reason) => log.warn({ reason }, problem),
  onUnknownSuccess: ({ resourceId }, { requestId }) =>
    log.warn(
      { requestId, resourceId: loggableId(resourceId) },
      'success notified for a pay-in we do not know: no credit so far',
    ),
  onCatchUpFailure: ({ id }, error) =>
    log.warn({ payinId: id, reason: failureReason(error) }, 'result notified early not read, next try later'),
});
