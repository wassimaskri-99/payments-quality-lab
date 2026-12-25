import type { FastifyBaseLogger } from 'fastify';
import type { CatchUpPayinDeps } from '../application/use-cases/catch-up-payin.js';
import type { ReadDashboardDeps } from '../application/use-cases/read-dashboard.js';
import type { ReceiveUnknownRefundDeps } from '../application/use-cases/receive-unknown-refund.js';
import type { AdminsReport } from '../application/use-cases/sync-admins.js';
import type { CreateRefundDeps } from '../application/use-cases/create-refund.js';
import type { ReceiveRefundNotificationDeps } from '../application/use-cases/receive-refund-notification.js';
import type { ReceiveProviderNotificationDeps } from '../application/use-cases/receive-provider-notification.js';
import { loggableId } from '../infrastructure/logging/request-line.js';
import { failureReason } from '../infrastructure/messaging/failure-reason.js';
import type { OnStorageProblem } from '../infrastructure/persistence/postgres/postgres-database.js';

/** What the use cases and the storage tell the operator, without a request that fails. */
export interface Alerts {
  readonly onStorageProblem: OnStorageProblem;
  readonly onUnknownSuccess: ReceiveProviderNotificationDeps['onUnknownSuccess'];
  readonly onSuccessAfterFailure: ReceiveProviderNotificationDeps['onSuccessAfterFailure'];
  readonly onUnknownRefundSuccess: ReceiveUnknownRefundDeps['onUnknownSuccess'];
  readonly onRefundSuccessAfterFailure: ReceiveRefundNotificationDeps['onSuccessAfterFailure'];
  readonly onUndecidedRefund: ReceiveUnknownRefundDeps['onUndecided'];
  readonly onCatchUpFailure: CatchUpPayinDeps['onFailure'];
  readonly onUnknownRefund: CreateRefundDeps['onUnknownResult'];
  readonly onLedgerProblem: ReadDashboardDeps['onLedgerProblem'];
  readonly onAdminsStored: (report: AdminsReport) => void;
}

const payinAlerts = (log: FastifyBaseLogger) =>
  ({
    onUnknownSuccess: ({ resourceId }, { requestId }) =>
      log.warn(
        { requestId, resourceId: loggableId(resourceId) },
        'success notified for a pay-in we do not know: no credit so far',
      ),
    onSuccessAfterFailure: ({ id }, { requestId }) =>
      log.warn(
        { requestId, payinId: id },
        'success notified for a pay-in stored as FAILED, not confirmed and nothing changed: compare it in Mangopay',
      ),
    onCatchUpFailure: ({ id }, error) =>
      log.warn({ payinId: id, reason: failureReason(error) }, 'result notified early not read, next try later'),
  }) satisfies Partial<Alerts>;

const refundAlerts = (log: FastifyBaseLogger) =>
  ({
    onUnknownRefundSuccess: ({ resourceId }, { requestId }) =>
      log.warn(
        { requestId, resourceId: loggableId(resourceId) },
        'success notified for a refund that is none of ours, probably made in Mangopay itself: the ledger does not count it',
      ),
    onRefundSuccessAfterFailure: ({ id, payinId }, { requestId }) =>
      log.warn(
        { requestId, refundId: id, payinId },
        'success notified for a refund stored as FAILED, not confirmed and nothing changed: compare it in Mangopay',
      ),
    onUndecidedRefund: ({ resourceId, type }, suspects, { requestId }) =>
      log.error(
        { requestId, type, resourceId: loggableId(resourceId), refundIds: suspects.map(({ id }) => id) },
        'refund ended at Mangopay that may be one of these of ours, nothing changed: an admin must compare them in Mangopay',
      ),
    onUnknownRefund: ({ id, payinId }, error) =>
      log.warn(
        { refundId: id, payinId, reason: failureReason(error) },
        'refund without a result, its amount stays reserved',
      ),
  }) satisfies Partial<Alerts>;

const serviceAlerts = (log: FastifyBaseLogger) =>
  ({
    onStorageProblem: (problem, reason) => log.warn({ reason }, problem),
    onLedgerProblem: (error, { requestId }) =>
      log.warn({ requestId, reason: failureReason(error) }, 'ledger not read, the dashboard is shown without it'),
    onAdminsStored: ({ active, refused }) => {
      for (const accountId of refused) {
        log.error({ accountId }, 'ADMIN_ACCOUNTS has the e-mail of this user account: it stays a user');
      }
      if (active === 0) log.warn('no admin in ADMIN_ACCOUNTS: nobody can open the admin space');
    },
  }) satisfies Partial<Alerts>;

export const alertsIn = (log: FastifyBaseLogger): Alerts => ({
  ...payinAlerts(log),
  ...refundAlerts(log),
  ...serviceAlerts(log),
});
