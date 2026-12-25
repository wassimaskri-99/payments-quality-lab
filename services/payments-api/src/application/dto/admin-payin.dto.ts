import type { PayerView } from './payer.dto.js';
import type { PayinView } from './payin.dto.js';

export interface AdminPayinView {
  readonly payin: PayinView;
  readonly payer: PayerView;
}

export interface AdminPayinDetails extends AdminPayinView {
  /** The oldest first. Always empty before PQL-25. */
  readonly refunds: readonly never[];
}
