import type { Payin } from '../../domain/payin/payin.js';
import type { PayinView } from './payin.dto.js';

export const toPayinView = (p: Payin): PayinView => ({
  id: p.id,
  payerId: p.payerId,
  amount: { value: p.amount.value, currency: p.amount.currency },
  status: p.status,
  ...(p.failureCode === undefined ? {} : { failureCode: p.failureCode }),
  redirectUrl: p.redirectUrl,
  returnUrl: p.returnUrl,
  providerPayinId: p.providerPayinId,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});
