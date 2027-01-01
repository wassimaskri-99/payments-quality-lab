import type { PayerView } from './payer.dto.js';
import type { PayinView } from './payin.dto.js';
import type { RefundView } from './refund.dto.js';

export interface AdminPayinView {
  readonly payin: PayinView;
  readonly payer: PayerView;
}

export interface AdminPayinDetails extends AdminPayinView {
  /** The oldest first. */
  readonly refunds: readonly RefundView[];
}
