import { readRefundEvent } from '../../domain/payment-event/payment-event.js';
import type { Refund } from '../../domain/refund/refund.js';
import type { TransactionalStores } from '../ports/unit-of-work.js';

/**
 * Stores what we have read of a refund at Mangopay and, when it is a result, leaves its event: together, and by one caller only.
 * false = somebody else ended it, or gave it another id, first: nothing stored. A refund that Mangopay never took has no event: no money, no id.
 */
export async function recordRefund(
  changed: Refund,
  { refunds, payins, outbox }: TransactionalStores,
): Promise<boolean> {
  if (!(await refunds.update(changed))) return false;
  if (changed.status === 'CREATED' || changed.providerRefundId === undefined) return true;
  const payin = await payins.findById(changed.payinId);
  if (!payin) throw new Error('Pay-in of a refund not found'); // the storage refuses a refund without its pay-in
  await outbox.add(readRefundEvent({ ...changed, providerRefundId: changed.providerRefundId }, payin), {
    requestId: changed.requestId,
  });
  return true;
}
