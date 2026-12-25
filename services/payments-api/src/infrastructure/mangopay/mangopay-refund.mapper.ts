import { ProviderFailure } from '../../application/ports/payment-provider.js';
import type { PayinRefundRequest, RefundQuery } from '../../application/ports/refund-provider.js';
import type { ProviderRefund, RefundResult } from '../../domain/refund/refund.js';
import type { MangopayCreateRefundDto, MangopayRefundDto } from './mangopay.dto.js';
import type { ProviderAnswer } from './resilient-http.js';

export const toCreateRefundDto = ({ providerUserId, amount }: PayinRefundRequest): MangopayCreateRefundDto => ({
  AuthorId: providerUserId,
  DebitedFunds: { Currency: amount.currency, Amount: amount.value },
  Fees: { Currency: amount.currency, Amount: 0 },
  Tag: 'payments-quality-lab',
});

const FAILURE_CODE = /^[0-9]{6}$/;

function resultOf({ Status, ResultCode }: Partial<MangopayRefundDto>): RefundResult | undefined {
  if (Status === 'SUCCEEDED') return { status: 'SUCCEEDED' };
  if (Status !== 'FAILED') return undefined;
  return { status: 'FAILED', ...(ResultCode && FAILURE_CODE.test(ResultCode) ? { failureCode: ResultCode } : {}) };
}

/** Without an Id nobody can find this refund again: "unavailable", because it may well exist. */
export function fromCreatedRefundDto({ body, attempts }: ProviderAnswer): ProviderRefund {
  const dto = (body ?? {}) as Partial<MangopayRefundDto>;
  if (typeof dto.Id !== 'string' || dto.Id === '') {
    throw new ProviderFailure('UNAVAILABLE', 'Provider answered without a refund Id', attempts);
  }
  const result = resultOf(dto);
  return { providerRefundId: dto.Id, ...(result ? { result } : {}) };
}

/** The result of the refund we ask about, of this pay-in and this amount: anything else proves nothing. */
export function toRefundResult({ body, attempts }: ProviderAnswer, query: RefundQuery): RefundResult | undefined {
  const dto = (body ?? {}) as Partial<MangopayRefundDto>;
  const { value, currency } = query.amount;
  const ours =
    dto.Id === query.providerRefundId &&
    dto.InitialTransactionId === query.providerPayinId &&
    dto.DebitedFunds?.Amount === value &&
    dto.DebitedFunds.Currency === currency;
  if (!ours) {
    throw new ProviderFailure('UNAVAILABLE', 'Provider answered about another refund, pay-in or amount', attempts);
  }
  return resultOf(dto);
}
