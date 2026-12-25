import { type CardPayinRequest, ProviderFailure } from '../../application/ports/payment-provider.js';
import type { PayinOutcome } from '../../domain/payin/payin.js';
import type { Money } from '../../domain/payin/value-objects.js';
import type { MangopayCardWebPayInDto, MangopayCreateCardWebPayInDto } from './mangopay.dto.js';
import type { ProviderAnswer } from './resilient-http.js';

export const toCreateCardWebPayInDto = (
  { providerUserId, amount, returnUrl }: CardPayinRequest,
  walletId: string,
): MangopayCreateCardWebPayInDto => ({
  AuthorId: providerUserId,
  CreditedWalletId: walletId,
  DebitedFunds: { Currency: amount.currency, Amount: amount.value },
  Fees: { Currency: amount.currency, Amount: 0 },
  ReturnURL: returnUrl,
  CardType: 'CB_VISA_MASTERCARD',
  Culture: 'FR',
  SecureMode: 'DEFAULT',
  Tag: 'payments-quality-lab',
});

const isWebAddress = (url: unknown): url is string => typeof url === 'string' && /^https?:\/\//.test(url);

/** Never trust the provider's payload: without an id and a page to go to, there is no pay-in to show (but maybe one to find). */
export function fromCreatedPayInDto({ body, attempts }: ProviderAnswer): {
  providerPayinId: string;
  redirectUrl: string;
} {
  const { Id, RedirectURL } = (body ?? {}) as Partial<MangopayCardWebPayInDto>;
  if (typeof Id !== 'string' || Id === '' || !isWebAddress(RedirectURL)) {
    throw new ProviderFailure('UNAVAILABLE', 'Provider answered without a pay-in Id or a RedirectURL', attempts);
  }
  return { providerPayinId: Id, redirectUrl: RedirectURL };
}

const FAILURE_CODE = /^[0-9]{6}$/;

/** The result of the pay-in we asked for, of the amount we asked for: anything else proves nothing. */
export function toPayinOutcome(answer: ProviderAnswer, id: string, amount: Money): PayinOutcome | undefined {
  const { Id, Status, ResultCode, DebitedFunds } = (answer.body ?? {}) as Partial<MangopayCardWebPayInDto>;
  const ours = Id === id && DebitedFunds?.Amount === amount.value && DebitedFunds.Currency === amount.currency;
  if (!ours)
    throw new ProviderFailure('UNAVAILABLE', 'Provider answered about another pay-in or amount', answer.attempts);
  if (Status === 'SUCCEEDED') return { status: 'SUCCEEDED' };
  if (Status !== 'FAILED') return undefined;
  return { status: 'FAILED', ...(ResultCode && FAILURE_CODE.test(ResultCode) ? { failureCode: ResultCode } : {}) };
}
