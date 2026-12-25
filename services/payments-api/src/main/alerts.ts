import type { FastifyBaseLogger } from 'fastify';
import type { CatchUpPayinDeps } from '../application/use-cases/catch-up-payin.js';
import type { ReadDashboardDeps } from '../application/use-cases/read-dashboard.js';
import type { ReceiveRefundNotificationDeps } from '../application/use-cases/receive-refund-notification.js';
import type { AdminsReport } from '../application/use-cases/sync-admins.js';
import type { CreateRefundDeps } from '../application/use-cases/create-refund.js';
import type { ReceiveProviderNotificationDeps } from '../application/use-cases/receive-provider-notification.js';
import { loggableId } from '../infrastructure/logging/request-line.js';
import { failureReason } from '../infrastructure/messaging/failure-reason.js';
import type { OnStorageProblem } from '../infrastructure/persistence/postgres/postgres-database.js';

/** What the use cases and the storage tell the operator, without a request that fails. */
export interface Alerts {
  readonly onStorageProblem: OnStorageProblem;
  readonly onUnknownSuccess: ReceiveProviderNotificationDeps['onUnknownSuccess'];
  readonly onUnknownRefundSuccess: ReceiveRefundNotificationDeps['onUnknownSuccess'];
  readonly onCatchUpFailure: CatchUpPayinDeps['onFailure'];
  readonly onUnknownRefund: CreateRefundDeps['onUnknownResult'];
  readonly onLedgerProblem: ReadDashboardDeps['onLedgerProblem'];
  readonly onAdminsStored: (report: AdminsReport) => void;
}

export const alertsIn = (log: FastifyBaseLogger): Alerts => ({
  onStorageProblem: (problem, reason) => log.warn({ reason }, problem),
  onUnknownSuccess: ({ resourceId }, { requestId }) =>
    log.warn(
      { requestId, resourceId: loggableId(resourceId) },
      'success notified for a pay-in we do not know: no credit so far',
    ),
  onUnknownRefundSuccess: ({ resourceId }, { requestId }) =>
    log.warn(
      { requestId, resourceId: loggableId(resourceId) },
      'success notified for a refund we do not know: found in the next minutes if it is ours, otherwise made elsewhere',
    ),
  onCatchUpFailure: ({ id }, error) =>
    log.warn({ payinId: id, reason: failureReason(error) }, 'result notified early not read, next try later'),
  onUnknownRefund: ({ id, payinId }, error) =>
    log.warn(
      { refundId: id, payinId, reason: failureReason(error) },
      'refund without a result, its amount stays reserved',
    ),
  onLedgerProblem: (error, { requestId }) =>
    log.warn({ requestId, reason: failureReason(error) }, 'ledger not read, the dashboard is shown without it'),
  onAdminsStored: ({ active, refused }) => {
    for (const accountId of refused) {
      log.error({ accountId }, 'ADMIN_ACCOUNTS has the e-mail of this user account: it stays a user');
    }
    if (active === 0) log.warn('no admin in ADMIN_ACCOUNTS: nobody can open the admin space');
  },
});
