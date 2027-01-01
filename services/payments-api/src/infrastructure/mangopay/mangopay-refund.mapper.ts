import { ProviderFailure } from '../../application/ports/payment-provider.js';
import type { PayinRefundRequest, RefundQuery } from '../../application/ports/refund-provider.js';
import { type ProviderRefund, type RefundAtProvider, RefundId, type RefundResult } from '../../domain/refund/refund.js';
import type { MangopayCreateRefundDto, MangopayRefundDto } from './mangopay.dto.js';
import type { ProviderAnswer } from './resilient-http.js';

/** Mangopay keeps the Tag and gives it back: "payments-quality-lab ref_…" says for which refund of ours it moved the money. */
const APP_TAG = 'payments-quality-lab';

export const toCreateRefundDto = ({
  refundId,
  providerUserId,
  amount,
}: PayinRefundRequest): MangopayCreateRefundDto => ({
  AuthorId: providerUserId,
  DebitedFunds: { Currency: amount.currency, Amount: amount.value },
  Fees: { Currency: amount.currency, Amount: 0 },
  Tag: `${APP_TAG} ${refundId}`,
});

/**
 * What the Idempotency-Key is made from: the body as it was before our id was in its Tag. With the new Tag, a refund asked by
 * the version of before and asked again by this one would get another key, so the money would leave twice.
 */
export const keyedContent = (body: MangopayCreateRefundDto): MangopayCreateRefundDto => ({ ...body, Tag: APP_TAG });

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

const NAMED_TAG = new RegExp(`^${APP_TAG} (ref_[a-z0-9]{12})$`);

/** `madeFor` of a Tag; a Tag that we never write says nothing. */
function askedFor(tag: unknown): Pick<RefundAtProvider, 'madeFor'> {
  if (tag === APP_TAG) return { madeFor: 'unnamed' };
  const id = typeof tag === 'string' ? NAMED_TAG.exec(tag)?.[1] : undefined;
  return id === undefined ? {} : { madeFor: RefundId.parse(id) };
}

/** A refund that we only know by its id: without its pay-in or its amount, nothing can be said of it. */
export function toRefundAtProvider({ body, attempts }: ProviderAnswer, providerRefundId: string): RefundAtProvider {
  const dto = (body ?? {}) as Partial<MangopayRefundDto>;
  const { InitialTransactionId: providerPayinId, DebitedFunds: funds } = dto;
  if (dto.Id !== providerRefundId || !providerPayinId || !funds) {
    throw new ProviderFailure('UNAVAILABLE', 'Provider answered about another refund, or without its pay-in', attempts);
  }
  const result = resultOf(dto);
  const amount = { value: funds.Amount, currency: funds.Currency };
  return { providerRefundId, providerPayinId, amount, ...askedFor(dto.Tag), ...(result ? { result } : {}) };
}
