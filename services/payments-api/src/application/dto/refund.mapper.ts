import type { Refund } from '../../domain/refund/refund.js';
import type { RefundView } from './refund.dto.js';

export const toRefundView = (r: Refund): RefundView => ({
  id: r.id,
  payinId: r.payinId,
  amount: { value: r.amount.value, currency: r.amount.currency },
  status: r.status,
  ...(r.failureCode === undefined ? {} : { failureCode: r.failureCode }),
  ...(r.providerRefundId === undefined ? {} : { providerRefundId: r.providerRefundId }),
  requestedBy: { accountId: r.requestedBy.accountId, email: r.requestedBy.email },
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});
