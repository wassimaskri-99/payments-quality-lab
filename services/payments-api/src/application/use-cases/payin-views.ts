import type { Payin } from '../../domain/payin/payin.js';
import type { PayinView } from '../dto/payin.dto.js';
import { toPayinView } from '../dto/payin.mapper.js';
import type { RefundRepository } from '../ports/refund-repository.js';

/** Pay-ins as they are shown, each with what was given back. */
export async function payinViews(
  payins: readonly Payin[],
  refunds: Pick<RefundRepository, 'refundedCents'>,
): Promise<readonly PayinView[]> {
  const refunded = await refunds.refundedCents(payins.map(({ id }) => id));
  return payins.map(payin => toPayinView(payin, refunded.get(payin.id)));
}
