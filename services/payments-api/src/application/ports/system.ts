import type { AccountId } from '../../domain/account/value-objects.js';
import type { PayerId } from '../../domain/payer/value-objects.js';
import type { PayinId } from '../../domain/payin/value-objects.js';
import type { RefundId } from '../../domain/refund/refund.js';

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  newPayerId(): PayerId;
  newPayinId(): PayinId;
  newAccountId(): AccountId;
  newRefundId(): RefundId;
}
